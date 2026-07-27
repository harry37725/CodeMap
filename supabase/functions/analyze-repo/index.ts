import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const SUPPORTED_EXTENSIONS = [".js", ".ts", ".jsx", ".tsx", ".py"];

// Matches: import X from '...'; import { a } from "..."; import '...';
const JS_IMPORT_RE = /import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
// Matches: require('...'); require("...")
const REQUIRE_RE = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
// Matches: import os; from os import path; from package.module import a, b
const PY_IMPORT_RE = /^\s*(?:from\s+([\w\.]+)\s+import\s+[\w\*,\s]+|import\s+([\w\.]+(?:\s+as\s+\w+)?))$/gm;

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
  url?: string;
}

function parseGithubUrl(raw: string): { owner: string; repo: string; branch: string } {
  const u = new URL(raw.trim());
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts.length < 2) throw new Error("Invalid GitHub URL");
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/, "");
  const branch = parts[3] && parts[2] === "tree" ? decodeURIComponent(parts.slice(3).join("/")) : "HEAD";
  return { owner, repo, branch };
}

function hasSupportedExt(path: string): boolean {
  return SUPPORTED_EXTENSIONS.some((ext) => path.endsWith(ext));
}

function extractImports(content: string, filepath: string): string[] {
  const imports: string[] = [];
  const seen = new Set<string>();
  const push = (v: string) => {
    if (v && !seen.has(v)) {
      seen.add(v);
      imports.push(v);
    }
  };

  let m: RegExpExecArray | null;
  while ((m = JS_IMPORT_RE.exec(content)) !== null) push(m[1]);
  JS_IMPORT_RE.lastIndex = 0;
  while ((m = REQUIRE_RE.exec(content)) !== null) push(m[1]);
  REQUIRE_RE.lastIndex = 0;
  if (filepath.endsWith(".py")) {
    while ((m = PY_IMPORT_RE.exec(content)) !== null) {
      push(m[1] || m[2]);
    }
    PY_IMPORT_RE.lastIndex = 0;
  }
  return imports;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const githubUrl: string | undefined = body.github_url;
    if (!githubUrl) {
      return new Response(JSON.stringify({ error: "github_url is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Create repo record in pending state.
    const { data: repo, error: repoErr } = await supabase
      .from("repos")
      .insert({ github_url: githubUrl, status: "processing" })
      .select()
      .single();
    if (repoErr || !repo) {
      return new Response(JSON.stringify({ error: repoErr?.message || "Failed to create repo" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const repoId = repo.id;

    const markFailed = async (message: string) => {
      await supabase.from("repos").update({ status: "failed" }).eq("id", repoId);
      return new Response(JSON.stringify({ error: message, repo_id: repoId }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    };

    let owner: string, repoName: string, branch: string;
    try {
      ({ owner, repo: repoName, branch } = parseGithubUrl(githubUrl));
    } catch (e) {
      return await markFailed(e.message);
    }

    // Fetch the file tree (recursive).
    const treeUrl = `https://api.github.com/repos/${owner}/${repoName}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
    const treeRes = await fetch(treeUrl, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "codemap",
        ...(Deno.env.get("GITHUB_TOKEN") ? { Authorization: `Bearer ${Deno.env.get("GITHUB_TOKEN")}` } : {}),
      },
    });
    if (!treeRes.ok) {
      const detail = await treeRes.text();
      return await markFailed(`GitHub tree fetch failed (${treeRes.status}): ${detail.slice(0, 200)}`);
    }
    const treeJson = await treeRes.json();
    const entries: TreeEntry[] = (treeJson.tree || []).filter(
      (e: TreeEntry) => e.type === "blob" && hasSupportedExt(e.path)
    );

    if (entries.length === 0) {
      await supabase.from("repos").update({ status: "complete" }).eq("id", repoId);
      return new Response(JSON.stringify({ repo_id: repoId, file_count: 0, status: "complete" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Fetch raw content for each file and extract imports.
    const rawBase = `https://raw.githubusercontent.com/${owner}/${repoName}/${encodeURIComponent(branch)}/`;
    const rows: Array<{ repo_id: string; filepath: string; imports: string[] }> = [];
    const BATCH = 8;
    for (let i = 0; i < entries.length; i += BATCH) {
      const batch = entries.slice(i, i + BATCH);
      const results = await Promise.all(
        batch.map(async (entry) => {
          const contentRes = await fetch(rawBase + entry.path, {
            headers: Deno.env.get("GITHUB_TOKEN")
              ? { Authorization: `Bearer ${Deno.env.get("GITHUB_TOKEN")}` }
              : {},
          });
          if (!contentRes.ok) return { filepath: entry.path, imports: [] as string[] };
          const content = await contentRes.text();
          return { filepath: entry.path, imports: extractImports(content, entry.path) };
        })
      );
      for (const r of results) rows.push({ repo_id: repoId, ...r });
    }

    const { error: insertErr } = await supabase.from("files").insert(rows);
    if (insertErr) {
      return await markFailed(`Failed to insert files: ${insertErr.message}`);
    }

    await supabase.from("repos").update({ status: "complete" }).eq("id", repoId);

    return new Response(
      JSON.stringify({ repo_id: repoId, file_count: rows.length, status: "complete" }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
