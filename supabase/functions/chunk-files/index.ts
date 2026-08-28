import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const FALLBACK_BLOCK_SIZE = 50;

// Postgres text/jsonb columns reject NUL bytes (\u0000) and lone UTF-16
// surrogates outright — this is the source of "unsupported Unicode escape
// sequence" insert failures. Real-world repos occasionally contain these
// (minified assets, oddly-encoded files, binary content misdetected as
// text), so we strip them before a file's content ever reaches the chunker
// or the DB, rather than letting one bad file fail the whole insert batch.
function sanitizeText(text: string): string {
  let cleaned = text.replace(/\u0000/g, "");
  cleaned = cleaned.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/g,
    ""
  );
  return cleaned;
}

interface FileRow {
  id: string;
  filepath: string;
  imports: string[];
}

interface Chunk {
  repo_id: string;
  file_id: string;
  chunk_type: "function" | "class" | "file";
  name: string | null;
  code: string;
  start_line: number;
  end_line: number;
}

// Declaration patterns per language family. Each returns {name, type} or null.
// Matches top-level (column 0) declarations only.
function declarationOf(line: string, filepath: string): { name: string; type: "function" | "class" } | null {
  const lower = filepath.toLowerCase();

  // Python: def foo( / class Foo(
  if (lower.endsWith(".py")) {
    const fn = line.match(/^(?:async\s+)?def\s+(\w+)\s*\(/);
    if (fn) return { name: fn[1], type: "function" };
    const cls = line.match(/^class\s+(\w+)\b/);
    if (cls) return { name: cls[1], type: "class" };
    return null;
  }

  // JS/TS: function foo( / class Foo / const foo = (...) => / export function / export default function
  if (/\.(mjs|cjs|js|jsx|ts|tsx|vue|svelte|astro)$/.test(lower)) {
    const fn = line.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+(\w+)/);
    if (fn) return { name: fn[1], type: "function" };
    const cls = line.match(/^(?:export\s+)?class\s+(\w+)/);
    if (cls) return { name: cls[1], type: "class" };
    // const foo = (...) => { / const foo = function(...) { / export const foo = (...) =>
    const arrow = line.match(/^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>/);
    if (arrow) return { name: arrow[1], type: "function" };
    return null;
  }

  // C/C++: type foo(...) { — heuristic: line has ( and ends with { or starts a block
  if (/\.(c|h|cc|cpp|cxx|hpp|hxx)$/.test(lower)) {
    const fn = line.match(/^(?:[\w\*]+\s+)+(\w+)\s*\([^)]*\)\s*\{?/);
    if (fn && line.includes("(") && !line.endsWith(";")) return { name: fn[1], type: "function" };
    return null;
  }

  // Go: func Foo( / func (r *Type) Foo(
  if (lower.endsWith(".go")) {
    const fn = line.match(/^func\s+(?:\([^)]*\)\s+)?(\w+)\s*\(/);
    if (fn) return { name: fn[1], type: "function" };
    const cls = line.match(/^type\s+(\w+)\s+struct\b/);
    if (cls) return { name: cls[1], type: "class" };
    return null;
  }

  // Rust: fn foo( / struct Foo / enum Foo / impl Foo
  if (lower.endsWith(".rs")) {
    const fn = line.match(/^(?:pub\s+)?fn\s+(\w+)/);
    if (fn) return { name: fn[1], type: "function" };
    const cls = line.match(/^(?:pub\s+)?(?:struct|enum)\s+(\w+)/);
    if (cls) return { name: cls[1], type: "class" };
    return null;
  }

  // Java/Kotlin/Scala
  if (/\.(java|kt|kts|scala|sc)$/.test(lower)) {
    const fn = line.match(/^(?:public|private|protected)?\s*(?:static\s+)?(?:\w+\s+)+(\w+)\s*\([^)]*\)\s*\{?/);
    if (fn) return { name: fn[1], type: "function" };
    const cls = line.match(/^(?:public\s+)?class\s+(\w+)/);
    if (cls) return { name: cls[1], type: "class" };
    return null;
  }

  // Ruby: def foo / class Foo
  if (lower.endsWith(".rb")) {
    const fn = line.match(/^def\s+(\w+)/);
    if (fn) return { name: fn[1], type: "function" };
    const cls = line.match(/^class\s+(\w+)/);
    if (cls) return { name: cls[1], type: "class" };
    return null;
  }

  // PHP: function foo( / class Foo
  if (lower.endsWith(".php")) {
    const fn = line.match(/^(?:public|private|protected)?\s*function\s+(\w+)/);
    if (fn) return { name: fn[1], type: "function" };
    const cls = line.match(/^(?:abstract\s+)?class\s+(\w+)/);
    if (cls) return { name: cls[1], type: "class" };
    return null;
  }

  // C#: void Foo( / class Foo
  if (lower.endsWith(".cs")) {
    const fn = line.match(/^(?:public|private|protected|internal)?\s*(?:static\s+)?(?:\w+\s+)+(\w+)\s*\([^)]*\)\s*\{?/);
    if (fn) return { name: fn[1], type: "function" };
    const cls = line.match(/^(?:public\s+)?class\s+(\w+)/);
    if (cls) return { name: cls[1], type: "class" };
    return null;
  }

  return null;
}

function isIgnoredFile(filepath: string): boolean {
  const lower = filepath.toLowerCase();
  const filename = lower.split("/").pop() || "";

  if (
    filename === "package-lock.json" ||
    filename === "yarn.lock" ||
    filename === "pnpm-lock.yaml" ||
    filename === "bun.lockb" ||
    filename === "go.sum" ||
    filename === "cargo.lock" ||
    filename === "composer.lock"
  ) {
    return true;
  }

  if (filename.endsWith(".min.js") || filename.endsWith(".min.css") || filename.endsWith(".map")) {
    return true;
  }

  if (
    lower.includes("node_modules/") ||
    lower.includes(".git/") ||
    lower.endsWith(".png") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".gif") ||
    lower.endsWith(".svg") ||
    lower.endsWith(".ico")
  ) {
    return true;
  }

  return false;
}

// Languages where indentation defines block scope (Python, Ruby).
function isIndentBlockLang(filepath: string): boolean {
  const lower = filepath.toLowerCase();
  return lower.endsWith(".py") || lower.endsWith(".rb");
}

function chunkFile(content: string, filepath: string): Omit<Chunk, "repo_id" | "file_id">[] {
  const lines = content.split("\n");
  const out: Omit<Chunk, "repo_id" | "file_id">[] = [];
  const indentLang = isIndentBlockLang(filepath);

  // Find top-level declaration boundaries.
  interface Boundary {
    lineIdx: number;
    name: string;
    type: "function" | "class";
  }
  const boundaries: Boundary[] = [];
  for (let i = 0; i < lines.length; i++) {
    // Top-level = no leading whitespace (or for brace-langs, column 0).
    if (/^\S/.test(lines[i])) {
      const decl = declarationOf(lines[i], filepath);
      if (decl) boundaries.push({ lineIdx: i, name: decl.name, type: decl.type });
    }
  }

  if (boundaries.length === 0) {
    // Fallback: split into ~50-line blocks.
    for (let i = 0; i < lines.length; i += FALLBACK_BLOCK_SIZE) {
      const end = Math.min(i + FALLBACK_BLOCK_SIZE, lines.length);
      const block = lines.slice(i, end).join("\n");
      if (block.trim().length === 0) continue;
      out.push({
        chunk_type: "file",
        name: null,
        code: block,
        start_line: i + 1,
        end_line: end,
      });
    }
    return out;
  }

  // For indent-based languages, a block ends when the next line is at column 0
  // (or at the next boundary). For brace languages, we find the matching closing brace.
  for (let b = 0; b < boundaries.length; b++) {
    const start = boundaries[b].lineIdx;
    let end: number;
    if (b + 1 < boundaries.length) {
      end = boundaries[b + 1].lineIdx;
    } else {
      end = lines.length;
    }
    // For indent langs, trim trailing blank/de-indented lines.
    if (indentLang) {
      while (end > start + 1 && lines[end - 1].trim() === "") end--;
    }
    const code = lines.slice(start, end).join("\n");
    if (code.trim().length === 0) continue;
    out.push({
      chunk_type: boundaries[b].type,
      name: boundaries[b].name,
      code,
      start_line: start + 1,
      end_line: end,
    });
  }

  // If no chunks were produced (e.g. all empty), emit the whole file as one chunk.
  if (out.length === 0 && content.trim().length > 0) {
    out.push({
      chunk_type: "file",
      name: null,
      code: content,
      start_line: 1,
      end_line: lines.length,
    });
  }
  return out;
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

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Clear any existing chunks for this repo (idempotent re-run).
    await supabase.from("chunks").delete().eq("repo_id", repoId);

    // We need file content. The files table stores imports but not content,
    // so we re-fetch raw content from the repo's github_url.
    const { data: repo, error: repoErr } = await supabase
      .from("repos")
      .select("id, github_url")
      .eq("id", repoId)
      .maybeSingle();
    if (repoErr || !repo) {
      return new Response(JSON.stringify({ error: "Repo not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: files, error: filesErr } = await supabase
      .from("files")
      .select("id, filepath")
      .eq("repo_id", repoId);
    if (filesErr) {
      return new Response(JSON.stringify({ error: filesErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!files || files.length === 0) {
      return new Response(JSON.stringify({ repo_id: repoId, chunks_created: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Parse owner/repo/branch from github_url to build raw URLs.
    const u = new URL(repo.github_url);
    const parts = u.pathname.split("/").filter(Boolean);
    const owner = parts[0];
    const repoName = parts[1].replace(/\.git$/, "");
    const branch = parts[3] && parts[2] === "tree" ? encodeURIComponent(parts.slice(3).join("/")) : "HEAD";
    const rawBase = `https://raw.githubusercontent.com/${owner}/${repoName}/${branch}/`;

    const fileRows = files as FileRow[];
    const allChunks: Chunk[] = [];
    const BATCH = 10;

    for (let i = 0; i < fileRows.length; i += BATCH) {
      const batch = fileRows.slice(i, i + BATCH);
      const results = await Promise.all(
        batch.map(async (f) => {
          if (isIgnoredFile(f.filepath)) return [];
          const contentRes = await fetch(rawBase + f.filepath, {
            headers: Deno.env.get("GITHUB_TOKEN")
              ? { Authorization: `Bearer ${Deno.env.get("GITHUB_TOKEN")}` }
              : {},
          });
          if (!contentRes.ok) return [];
          const content = sanitizeText(await contentRes.text());
          const chunks = chunkFile(content, f.filepath);
          return chunks.map((c) => ({ ...c, repo_id: repoId, file_id: f.id }));
        })
      );
      for (const r of results) allChunks.push(...(r as Chunk[]));
    }

    // Insert in batches to avoid payload limits.
    const INSERT_BATCH = 100;
    for (let i = 0; i < allChunks.length; i += INSERT_BATCH) {
      const batch = allChunks.slice(i, i + INSERT_BATCH);
      const { error: insertErr } = await supabase.from("chunks").insert(batch);
      if (insertErr) {
        return new Response(JSON.stringify({ error: `Insert failed: ${insertErr.message}` }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    return new Response(
      JSON.stringify({ repo_id: repoId, chunks_created: allChunks.length }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
