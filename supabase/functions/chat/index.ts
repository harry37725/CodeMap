import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const HF_MODEL = "sentence-transformers/all-MiniLM-L6-v2";
const HF_API = `https://api-inference.huggingface.co/pipeline/feature-extraction/${HF_MODEL}`;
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
  const tokenEmbeddings = (data as number[][][])[0];
  if (!tokenEmbeddings || tokenEmbeddings.length === 0) return new Array(384).fill(0);
  const dim = tokenEmbeddings[0].length;
  const sum = new Array(dim).fill(0);
  for (const tok of tokenEmbeddings) {
    for (let d = 0; d < dim; d++) sum[d] += tok[d] || 0;
  }
  const mean = sum.map((s) => s / tokenEmbeddings.length);
  const norm = Math.sqrt(mean.reduce((a, b) => a + b * b, 0)) || 1;
  return mean.map((v) => v / norm);
}

function vectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}

async function callClaude(question: string, context: MatchChunk[], apiKey: string): Promise<string> {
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

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-3-5-sonnet-20241022",
      max_tokens: 1024,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Claude API failed (${res.status}): ${detail.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = (data.content || [])
    .map((b: { type: string; text?: string }) => b.text || "")
    .join("");
  return text;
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
    const claudeKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!hfKey) {
      return new Response(JSON.stringify({ error: "HUGGINGFACE_API_KEY secret not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!claudeKey) {
      return new Response(JSON.stringify({ error: "ANTHROPIC_API_KEY secret not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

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
    const answer = await callClaude(question, context, claudeKey);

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
