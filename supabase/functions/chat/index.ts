import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

async function getAuthenticatedClient(req: Request) {
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "Authentication is required" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const client = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authorization } } }
  );
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) {
    return new Response(JSON.stringify({ error: "A valid sign-in is required" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return { client, user };
}

const HF_MODEL = "sentence-transformers/all-MiniLM-L6-v2";
const HF_API = `https://router.huggingface.co/hf-inference/models/${HF_MODEL}/pipeline/feature-extraction`;
const MAX_QUESTION_CHARS = 500;

interface MatchChunk {
  id: string;
  filepath: string;
  name: string | null;
  start_line: number;
  end_line: number;
  code: string;
  chunk_type: string;
}

function l2Normalize(vec: number[]): number[] {
  const norm = Math.sqrt(vec.reduce((a, b) => a + b * b, 0)) || 1;
  return vec.map((v) => v / norm);
}

function meanPoolTokens(tokenEmbeddings: number[][]): number[] {
  const dim = tokenEmbeddings[0].length;
  const sum = new Array(dim).fill(0);
  for (const tok of tokenEmbeddings) {
    for (let d = 0; d < dim; d++) sum[d] += tok[d] || 0;
  }
  return sum.map((s) => s / tokenEmbeddings.length);
}

async function embedQuestion(text: string, apiKey: string): Promise<number[]> {
  const res = await fetch(HF_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ inputs: [text], options: { wait_for_model: true } }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`HF embedding failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  const data = await res.json();
  // The router API returns one entry per input. That entry is either already a
  // flat pooled vector (number[]) or raw per-token embeddings (number[][]) —
  // detect which shape we got and only mean-pool in the latter case.
  const entry = (data as unknown[])[0] as number[] | number[][];
  if (!entry || entry.length === 0) return new Array(384).fill(0);
  const isTokenLevel = Array.isArray(entry[0]);
  const pooled = isTokenLevel ? meanPoolTokens(entry as number[][]) : (entry as number[]);
  return l2Normalize(pooled);
}

function vectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}

async function callGroq(question: string, context: MatchChunk[], apiKey: string): Promise<string> {
  const contextBlocks = context
    .map(
      (c, i) =>
        `--- Context ${i + 1}: ${c.filepath}${c.name ? ` (${c.chunk_type}: ${c.name})` : ""} [lines ${c.start_line}-${c.end_line}] ---\n${c.code}`
    )
    .join("\n\n");

  const systemPrompt =
    "You are CodeMap, an assistant that answers questions about a software repository. " +
    "Answer using ONLY the provided code context. " +
    "When your answer relies on specific code, state which file(s) it is based on. " +
    "If the provided context does not contain enough information to answer, say so explicitly rather than guessing. " +
    "Keep answers concise and technical.";

  const userPrompt =
    `Here are code chunks from the repository, retrieved by semantic similarity to your question:\n\n${contextBlocks}\n\n` +
    `Question: ${question}\n\nAnswer:`;

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "openai/gpt-oss-120b",
      max_completion_tokens: 1024,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Groq API failed (${res.status}): ${detail.slice(0, 300)}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || "";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const repoId: string | undefined = body.repoId;
    const question: string | undefined = body.question;
    if (!repoId || !question) {
      return new Response(JSON.stringify({ error: "repoId and question are required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const hfKey = Deno.env.get("HUGGINGFACE_API_KEY");
    const groqKey = Deno.env.get("GROQ_API_KEY");
    if (!hfKey) {
      return new Response(JSON.stringify({ error: "HUGGINGFACE_API_KEY secret not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!groqKey) {
      return new Response(JSON.stringify({ error: "GROQ_API_KEY secret not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const auth = await getAuthenticatedClient(req);
    if (auth instanceof Response) return auth;
    const { client: supabase } = auth;

    // Embed the question.
    const questionEmbedding = await embedQuestion(question.slice(0, MAX_QUESTION_CHARS), hfKey);

    // Cosine similarity search against chunks for this repo.
    const { data: matches, error: matchErr } = await supabase.rpc("match_chunks", {
      p_repo_id: repoId,
      p_embedding: vectorLiteral(questionEmbedding),
      p_limit: 6,
    });
    if (matchErr) {
      return new Response(JSON.stringify({ error: `Search failed: ${matchErr.message}` }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!matches || matches.length === 0) {
      return new Response(
        JSON.stringify({
          answer: "I couldn't find any relevant code chunks for this repository. Make sure the code has been chunked and embedded first.",
          sources: [],
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const context = matches as MatchChunk[];

    // Call Claude with retrieved context.
    const answer = await callGroq(question, context, groqKey);

    const sources = context.map((c) => ({
      filepath: c.filepath,
      name: c.name,
      startLine: c.start_line,
      endLine: c.end_line,
      code: c.code,
    }));

    return new Response(
      JSON.stringify({ answer, sources }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
