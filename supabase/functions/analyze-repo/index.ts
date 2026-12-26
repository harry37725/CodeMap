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

// Skip obvious binary/asset/generated files — everything else is ranked.
const BLOCKED_EXTENSIONS = [
  ".png", ".jpg", ".jpeg", ".gif", ".ico", ".bmp", ".tiff", ".webp", ".svg",
  ".mp4", ".mp3", ".wav", ".ogg", ".avi", ".mov", ".webm",
  ".zip", ".tar", ".gz", ".bz2", ".7z", ".rar",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".dat",
  ".lock", ".min.js", ".min.css",
  ".pyc", ".pyo", ".class", ".o", ".a", ".lib",
];

const BLOCKED_DIRS = [
  "node_modules/", ".git/", "vendor/", "dist/", "build/", "__pycache__/",
  ".next/", ".nuxt/", ".output/", ".svelte-kit/", ".turbo/", ".vercel/",
];

const MAX_FILES = 2000;

// JS/TS: import X from '...'; import { a } from "..."; import '...';
const JS_IMPORT_RE = /import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
// JS/TS: require('...'); require("...")
const REQUIRE_RE = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
// Python: import os; from os import path
const PY_IMPORT_RE = /^\s*(?:from\s+([\w\.]+)\s+import\s+[\w\*,\s]+|import\s+([\w\.]+(?:\s+as\s+\w+)?))$/gm;
// C/C++: #include "..." or #include <...>
const C_INCLUDE_RE = /#include\s*[<"]([^>"]+)[>"]/g;
// Go: import "path" or import ( ... "path" ... )
const GO_IMPORT_RE = /import\s*(?:\(\s*([\s\S]*?)\s*\)|"([^"]+)")/g;
// Rust: use crate::...; use foo::bar;
const RUST_USE_RE = /use\s+([\w:]+(?:::\{[^}]*})?)/g;
// Java/Kotlin/Scala: import foo.bar.Baz;
const JAVA_IMPORT_RE = /import\s+([\w\.]+(?:\.\*)?);/g;
// Ruby: require_relative "..." ; require "..."
const RUBY_REQUIRE_RE = /require_relative?\s+['"]([^'"]+)['"]/g;
// PHP: require_once "..."; include "..."; require "..."; include_once "..."
const PHP_INCLUDE_RE = /(?:require|include)(_once)?\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
// C#: using foo.Bar;
const CS_USING_RE = /using\s+([\w\.]+);/g;
// CSS: @import "..." or @import url("...")
const CSS_IMPORT_RE = /@import\s+(?:url\()?['"]([^'"]+)['"]\)?/g;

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

function isBlocked(path: string): boolean {
  if (BLOCKED_DIRS.some((d) => path.startsWith(d) || path.includes("/" + d))) return true;
  const lower = path.toLowerCase();
  return BLOCKED_EXTENSIONS.some((ext) => lower.endsWith(ext));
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
  const lower = filepath.toLowerCase();

  // JS/TS/JSX/TSX — always run these (also catch .mjs, .cjs, .vue, .svelte)
  if (/\.(mjs|cjs|js|jsx|ts|tsx|vue|svelte|astro)$/.test(lower)) {
    while ((m = JS_IMPORT_RE.exec(content)) !== null) push(m[1]);
    JS_IMPORT_RE.lastIndex = 0;
    while ((m = REQUIRE_RE.exec(content)) !== null) push(m[1]);
    REQUIRE_RE.lastIndex = 0;
  }

  if (lower.endsWith(".py")) {
    while ((m = PY_IMPORT_RE.exec(content)) !== null) push(m[1] || m[2]);
    PY_IMPORT_RE.lastIndex = 0;
  }

  if (/\.(c|h|cc|cpp|cxx|hpp|hxx|c\+\+)$/.test(lower)) {
    while ((m = C_INCLUDE_RE.exec(content)) !== null) push(m[1]);
    C_INCLUDE_RE.lastIndex = 0;
  }

  if (lower.endsWith(".go")) {
    while ((m = GO_IMPORT_RE.exec(content)) !== null) {
      if (m[1]) {
        const blockMatches = m[1].match(/"([^"]+)"/g);
        if (blockMatches) for (const b of blockMatches) push(b.slice(1, -1));
      } else if (m[2]) {
        push(m[2]);
      }
    }
    GO_IMPORT_RE.lastIndex = 0;
  }

  if (lower.endsWith(".rs")) {
    while ((m = RUST_USE_RE.exec(content)) !== null) push(m[1]);
    RUST_USE_RE.lastIndex = 0;
  }

  if (/\.(java|kt|kts|scala|sc)$/.test(lower)) {
    while ((m = JAVA_IMPORT_RE.exec(content)) !== null) push(m[1]);
    JAVA_IMPORT_RE.lastIndex = 0;
  }

  if (lower.endsWith(".rb")) {
    while ((m = RUBY_REQUIRE_RE.exec(content)) !== null) push(m[1]);
    RUBY_REQUIRE_RE.lastIndex = 0;
  }

  if (lower.endsWith(".php")) {
    while ((m = PHP_INCLUDE_RE.exec(content)) !== null) push(m[2]);
    PHP_INCLUDE_RE.lastIndex = 0;
  }

  if (lower.endsWith(".cs")) {
    while ((m = CS_USING_RE.exec(content)) !== null) push(m[1]);
    CS_USING_RE.lastIndex = 0;
  }

  if (/\.(css|scss|sass|less|styl)$/.test(lower)) {
    while ((m = CSS_IMPORT_RE.exec(content)) !== null) push(m[1]);
    CSS_IMPORT_RE.lastIndex = 0;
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

    const auth = await getAuthenticatedClient(req);
    if (auth instanceof Response) return auth;
    const { client: supabase, user } = auth;

    const { data: repo, error: repoErr } = await supabase
      .from("repos")
      .insert({ github_url: githubUrl, status: "processing", user_id: user.id })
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
    const allEntries: TreeEntry[] = (treeJson.tree || []).filter(
      (e: TreeEntry) => e.type === "blob" && !isBlocked(e.path)
    );
    const entries = allEntries.slice(0, MAX_FILES);
    const truncated = allEntries.length > MAX_FILES;

    if (entries.length === 0) {
      await supabase.from("repos").update({ status: "complete" }).eq("id", repoId);
      return new Response(JSON.stringify({ repo_id: repoId, file_count: 0, status: "complete" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const rawBase = `https://raw.githubusercontent.com/${owner}/${repoName}/${encodeURIComponent(branch)}/`;
    const rows: Array<{ repo_id: string; filepath: string; imports: string[] }> = [];
    const BATCH = 10;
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
      JSON.stringify({ repo_id: repoId, file_count: rows.length, status: "complete", truncated }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
