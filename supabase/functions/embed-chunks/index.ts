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
const GEMINI_API = `https://generativelanguage.googleapis.com/v1beta/${GEMINI_MODEL}:batchEmbedContents`;
const EMBEDDING_MODEL = "gemini-embedding-001";
const EMBEDDING_DIMENSIONS = 384;
const BATCH_SIZE = 16;
const PAGE_SIZE = 1000;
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

interface GeminiBatchEmbeddingResponse {
  embeddings?: Array<{ values?: number[] }>;
}

function l2Normalize(vec: number[]): number[] {
  const norm = Math.sqrt(vec.reduce((a, b) => a + b * b, 0)) || 1;
  return vec.map((v) => v / norm);
}

async function embedTexts(texts: string[], apiKey: string): Promise<number[][]> {
  const res = await fetch(GEMINI_API, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: GEMINI_MODEL,
        content: { parts: [{ text }] },
        taskType: "RETRIEVAL_DOCUMENT",
        outputDimensionality: EMBEDDING_DIMENSIONS,
      })),
    }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Gemini embedding failed (${res.status}): ${detail.slice(0, 300)}`);
  }
  const data = (await res.json()) as GeminiBatchEmbeddingResponse;
  if (!data.embeddings || data.embeddings.length !== texts.length) {
    throw new Error(`Gemini returned ${data.embeddings?.length ?? 0} embeddings for ${texts.length} inputs`);
  }
  return data.embeddings.map(({ values }) => {
    if (
      !values ||
      values.length !== EMBEDDING_DIMENSIONS ||
      !values.every(Number.isFinite)
    ) {
      throw new Error(`Gemini returned an invalid embedding; expected ${EMBEDDING_DIMENSIONS} finite values`);
    }
    return l2Normalize(values);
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

    const apiKey = Deno.env.get("GEMINI_API_KEY");
    if (!apiKey) {
      return new Response(JSON.stringify({ error: "GEMINI_API_KEY secret not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const auth = await getAuthenticatedClient(req);
    if (auth instanceof Response) return auth;
    const { client: supabase } = auth;

    const chunks: ChunkRow[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data: page, error: chunksErr } = await supabase
        .from("chunks")
        .select("id, repo_id, file_id, chunk_type, code, start_line, end_line")
        .eq("repo_id", repoId)
        .or(`embedding_model.is.null,embedding_model.neq.${EMBEDDING_MODEL}`)
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1);
      if (chunksErr) {
        return new Response(JSON.stringify({ error: chunksErr.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      chunks.push(...((page || []) as ChunkRow[]));
      if (!page || page.length < PAGE_SIZE) break;
    }
    if (chunks.length === 0) {
      return new Response(JSON.stringify({ repo_id: repoId, embedded: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const chunkRows = chunks;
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
        embedding_model: EMBEDDING_MODEL,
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
