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

interface FileRow {
  id: string;
  filepath: string;
  centrality_score: number;
  in_degree: number;
  out_degree: number;
}

interface ChunkRow {
  file_id: string;
  name: string | null;
  chunk_type: string;
  start_line: number;
  end_line: number;
  code: string;
}

async function callGroq(prompt: string, apiKey: string): Promise<string> {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "openai/gpt-oss-120b",
      max_completion_tokens: 2000,
      messages: [
        {
          role: "system",
          content:
            "You are CodeMap, an assistant that generates onboarding documentation for software repositories. " +
            "You write clear, structured markdown for a new engineer joining the project.",
        },
        { role: "user", content: prompt },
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
    const repoId: string | undefined = body.repo_id;
    if (!repoId) {
      return new Response(JSON.stringify({ error: "repo_id is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const groqKey = Deno.env.get("GROQ_API_KEY");
    if (!groqKey) {
      return new Response(JSON.stringify({ error: "GROQ_API_KEY secret not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const auth = await getAuthenticatedClient(req);
    if (auth instanceof Response) return auth;
    const { client: supabase } = auth;

    // Top 10 files by centrality.
    const { data: topFiles, error: filesErr } = await supabase
      .from("files")
      .select("id, filepath, centrality_score, in_degree, out_degree")
      .eq("repo_id", repoId)
      .order("centrality_score", { ascending: false })
      .limit(10);
    if (filesErr) {
      return new Response(JSON.stringify({ error: filesErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!topFiles || topFiles.length === 0) {
      return new Response(JSON.stringify({ error: "No files found for repo" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const fileIds = (topFiles as FileRow[]).map((f) => f.id);

    // Fetch associated chunks for those files.
    const { data: chunks, error: chunksErr } = await supabase
      .from("chunks")
      .select("file_id, name, chunk_type, start_line, end_line, code")
      .in("file_id", fileIds)
      .order("file_id", { ascending: true })
      .order("start_line", { ascending: true });
    if (chunksErr) {
      return new Response(JSON.stringify({ error: chunksErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const fileRows = topFiles as FileRow[];
    const chunkRows = (chunks || []) as ChunkRow[];

    // Build context: for each top file, include its centrality + its chunks (truncated).
    const MAX_CHUNK_CODE = 400;
    const chunksByFile = new Map<string, ChunkRow[]>();
    for (const c of chunkRows) {
      const arr = chunksByFile.get(c.file_id) || [];
      arr.push(c);
      chunksByFile.set(c.file_id, arr);
    }

    const fileSections = fileRows
      .map((f, i) => {
        const fileChunks = chunksByFile.get(f.id) || [];
        const chunkTexts = fileChunks
          .slice(0, 2) // up to 2 chunks per file to keep prompt within Groq's TPM limit
          .map(
            (c) =>
              `  [${c.chunk_type}${c.name ? `: ${c.name}` : ""} lines ${c.start_line}-${c.end_line}]\n${c.code.slice(0, MAX_CHUNK_CODE)}`
          )
          .join("\n\n");
        return `### ${i + 1}. ${f.filepath}\nCentrality: ${f.centrality_score.toFixed(4)} | In-degree: ${f.in_degree} | Out-degree: ${f.out_degree}\n${chunkTexts}`;
      })
      .join("\n\n---\n\n");

    const prompt =
      `Here are the ${fileRows.length} most architecturally important files in a repository, ` +
      `ordered by centrality score (PageRank over the import dependency graph), along with their key code chunks:\n\n` +
      `${fileSections}\n\n` +
      `Generate a structured onboarding document in markdown for a new engineer joining this project. Include:\n` +
      `1. **Project Overview** — a concise summary of what this project appears to be and do.\n` +
      `2. **Key Architectural Components** — ordered by centrality score, explaining what each important file does and why it matters to the architecture.\n` +
      `3. **Suggested Reading Order** — a recommended sequence for a new engineer to read these files to build understanding.\n` +
      `4. **Notable Patterns** — any architectural patterns, conventions, or structural observations you can identify from the code.\n` +
      `Base your analysis only on the provided files and code. If something is unclear, say so rather than speculating.`;

    const content = await callGroq(prompt, groqKey);

    // Upsert into onboarding_docs (one per repo).
    const { error: upsertErr } = await supabase
      .from("onboarding_docs")
      .upsert({ repo_id: repoId, content }, { onConflict: "repo_id" });
    if (upsertErr) {
      return new Response(JSON.stringify({ error: upsertErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(
      JSON.stringify({ repo_id: repoId, generated: true }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
