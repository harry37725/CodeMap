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

const GEMINI_MODEL = "models/gemini-embedding-001";
const GEMINI_API = `https://generativelanguage.googleapis.com/v1beta/${GEMINI_MODEL}:embedContent`;
const EMBEDDING_DIMENSIONS = 384;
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

interface GeminiEmbeddingResponse {
  embedding?: { values?: number[] };
}

function l2Normalize(vec: number[]): number[] {
  const norm = Math.sqrt(vec.reduce((a, b) => a + b * b, 0)) || 1;
  return vec.map((v) => v / norm);
}

async function embedQuestion(text: string, apiKey: string): Promise<number[]> {
  const res = await fetch(GEMINI_API, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: GEMINI_MODEL,
      content: { parts: [{ text }] },
      taskType: "CODE_RETRIEVAL_QUERY",
      outputDimensionality: EMBEDDING_DIMENSIONS,
    }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Gemini embedding failed (${res.status}): ${detail.slice(0, 300)}`);
  }
  const data = (await res.json()) as GeminiEmbeddingResponse;
  const values = data.embedding?.values;
  if (
    !values ||
    values.length !== EMBEDDING_DIMENSIONS ||
    !values.every(Number.isFinite)
  ) {
    throw new Error(`Gemini returned an invalid embedding; expected ${EMBEDDING_DIMENSIONS} finite values`);
  }
  return l2Normalize(values);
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

    const geminiKey = Deno.env.get("GEMINI_API_KEY");
    const groqKey = Deno.env.get("GROQ_API_KEY");
    if (!geminiKey) {
      return new Response(JSON.stringify({ error: "GEMINI_API_KEY secret not configured" }), {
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
    const questionEmbedding = await embedQuestion(question.slice(0, MAX_QUESTION_CHARS), geminiKey);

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
