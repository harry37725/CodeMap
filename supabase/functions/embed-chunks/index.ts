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
const BATCH_SIZE = 16;
const MAX_CHUNK_CHARS = 1200;

interface ChunkRow {
  id: string;
  repo_id: string;
  file_id: string;
  chunk_type: string;
  code: string;
  start_line: number;
  end_line: number;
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

async function embedTexts(texts: string[], apiKey: string): Promise<number[][]> {
  const res = await fetch(HF_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ inputs: texts, options: { wait_for_model: true } }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`HF embedding failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  const data = await res.json();
  // The router API returns one entry per input. Each entry is either already a
  // flat pooled vector (number[]) or raw per-token embeddings (number[][]) —
  // detect which shape we got and only mean-pool in the latter case.
  return (data as unknown[]).map((entry) => {
    const arr = entry as number[] | number[][];
    if (!arr || arr.length === 0) return new Array(384).fill(0);
    const isTokenLevel = Array.isArray(arr[0]);
    const pooled = isTokenLevel ? meanPoolTokens(arr as number[][]) : (arr as number[]);
    return l2Normalize(pooled);
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const repoId: string | undefined = body.repo_id;
    if (!repoId) {
      return new Response(JSON.stringify({ error: "repo_id is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const apiKey = Deno.env.get("HUGGINGFACE_API_KEY");
    if (!apiKey) {
      return new Response(JSON.stringify({ error: "HUGGINGFACE_API_KEY secret not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const auth = await getAuthenticatedClient(req);
    if (auth instanceof Response) return auth;
    const { client: supabase } = auth;

    // Fetch all chunks with null embedding for this repo.
    const { data: chunks, error: chunksErr } = await supabase
      .from("chunks")
      .select("id, repo_id, file_id, chunk_type, code, start_line, end_line")
      .eq("repo_id", repoId)
      .is("embedding", null);
    if (chunksErr) {
      return new Response(JSON.stringify({ error: chunksErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!chunks || chunks.length === 0) {
      return new Response(JSON.stringify({ repo_id: repoId, embedded: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const chunkRows = chunks as ChunkRow[];
    let embedded = 0;

    for (let i = 0; i < chunkRows.length; i += BATCH_SIZE) {
      const batch = chunkRows.slice(i, i + BATCH_SIZE);
      const inputs = batch.map((c) => c.code.slice(0, MAX_CHUNK_CHARS));
      const embeddings = await embedTexts(inputs, apiKey);
      console.log(`[embed-chunks] repo=${repoId} batch ${i / BATCH_SIZE + 1}/${Math.ceil(chunkRows.length / BATCH_SIZE)}: got ${embeddings.length} embeddings, dim=${embeddings[0]?.length || "?"}`);

      const updates = batch.map((c, idx) => ({
        id: c.id,
        repo_id: c.repo_id,
        file_id: c.file_id,
        chunk_type: c.chunk_type,
        code: c.code,
        start_line: c.start_line,
        end_line: c.end_line,
        embedding: `[${embeddings[idx].join(",")}]`,
      }));

      const { error: updateErr } = await supabase
        .from("chunks")
        .upsert(updates, { onConflict: "id" });
      if (updateErr) {
        console.error(`[embed-chunks] upsert failed for batch starting at chunk ${i}: ${updateErr.message}`);
        return new Response(JSON.stringify({ error: `Update failed: ${updateErr.message}` }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Verify the upsert actually stored embeddings (catches silent PostgREST type-cast failures)
      const { count: verifyCount } = await supabase
        .from("chunks")
        .select("id", { count: "exact", head: true })
        .in("id", batch.map((c) => c.id))
        .not("embedding", "is", null);
      if ((verifyCount ?? 0) !== batch.length) {
        console.error(`[embed-chunks] WARNING: expected ${batch.length} embedded chunks after upsert, found ${verifyCount ?? 0}. Embeddings may not be persisting correctly.`);
      }
      embedded += batch.length;
    }

    return new Response(
      JSON.stringify({ repo_id: repoId, embedded }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
