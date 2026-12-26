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
  repo_id: string;
  filepath: string;
  imports: string[];
}

// Extension families for resolution. We try each when resolving a base path.
const JS_EXTS = [".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro"];
const PY_EXTS = [".py", "/__init__.py"];
const C_EXTS = [".h", ".c", ".cc", ".cpp", ".cxx", ".hpp", ".hxx"];
const GO_EXTS = [".go"];
const RUST_EXTS = [".rs"];
const JVM_EXTS = [".java", ".kt", ".kts", ".scala", ".sc"];
const RB_EXTS = [".rb"];
const PHP_EXTS = [".php"];
const CS_EXTS = [".cs"];
const CSS_EXTS = [".css", ".scss", ".sass", ".less", ".styl"];

function dirOf(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

function basenameOf(path: string): string {
  return path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : path;
}

function joinPath(dir: string, rest: string): string {
  return dir ? `${dir}/${rest}` : rest;
}

function resolveRelative(imp: string, importerDir: string): string {
  if (imp.startsWith("/")) return imp.slice(1);
  if (imp.startsWith("./")) return joinPath(importerDir, imp.slice(2));
  if (imp.startsWith("../")) {
    let dir = importerDir;
    let rest = imp;
    while (rest.startsWith("../")) {
      dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
      rest = rest.slice(3);
    }
    return joinPath(dir, rest);
  }
  return joinPath(importerDir, imp);
}

function tryCandidates(bases: string[], exts: string[], fileSet: Set<string>): string | null {
  for (const base of bases) {
    for (const ext of exts) {
      if (fileSet.has(base + ext)) return base + ext;
      if (ext.startsWith("/")) {
        if (fileSet.has(base + ext)) return base + ext;
      } else {
        if (fileSet.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
      }
    }
    if (fileSet.has(base)) return base;
  }
  return null;
}

/**
 * Resolve a bare filename (no path separators) by matching the basename of every
 * filepath in the repo. Prioritizes matches in the same directory as the importer.
 * Returns null if no file in the repo has a matching basename.
 */
function resolveByBasename(imp: string, importerDir: string, basenameIndex: Map<string, string[]>): string | null {
  const candidates = basenameIndex.get(imp);
  if (!candidates || candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];
  // Prefer a match in the same directory as the importing file.
  const sameDir = candidates.find((p) => dirOf(p) === importerDir);
  return sameDir || candidates[0];
}

/**
 * Resolve a raw import string to an actual filepath within the repo's file set.
 * Returns null for external package imports or unresolvable paths.
 * Strategy is language-aware but the final check is always: does this path exist in the repo?
 */
function resolveImport(
  rawImport: string,
  importerPath: string,
  fileSet: Set<string>,
  basenameIndex: Map<string, string[]>
): string | null {
  const imp = rawImport.trim();
  if (!imp) return null;
  const importerDir = dirOf(importerPath);
  const lower = importerPath.toLowerCase();

  // --- Relative-path style imports (JS/TS, CSS, PHP, Ruby require_relative, C #include "...") ---
  if (imp.startsWith(".") || imp.startsWith("/")) {
    const base = resolveRelative(imp, importerDir);
    let exts: string[];
    if (/\.(mjs|cjs|js|jsx|ts|tsx|vue|svelte|astro)$/.test(lower)) exts = JS_EXTS;
    else if (/\.(css|scss|sass|less|styl)$/.test(lower)) exts = CSS_EXTS;
    else if (lower.endsWith(".php")) exts = PHP_EXTS;
    else if (lower.endsWith(".rb")) exts = RB_EXTS;
    else if (/\.(c|h|cc|cpp|cxx|hpp|hxx)$/.test(lower)) exts = C_EXTS;
    else exts = JS_EXTS;
    return tryCandidates([base], exts, fileSet);
  }

  // --- Python: dotted module paths ---
  if (lower.endsWith(".py")) {
    const asPath = imp.replace(/\./g, "/");
    return tryCandidates([asPath], PY_EXTS, fileSet);
  }

  // --- C/C++: #include <foo/bar.h> or "foo/bar.h" → relative to root or importer ---
  if (/\.(c|h|cc|cpp|cxx|hpp|hxx)$/.test(lower)) {
    // Bare filename (no path separators): match by basename anywhere in the repo.
    if (!imp.includes("/")) {
      return resolveByBasename(imp, importerDir, basenameIndex);
    }
    return tryCandidates([imp, joinPath(importerDir, imp)], C_EXTS, fileSet);
  }

  // --- Go: import "path/to/pkg" → relative to root ---
  if (lower.endsWith(".go")) {
    return tryCandidates([imp], GO_EXTS, fileSet);
  }

  // --- Rust: use crate::foo::bar; use foo::bar (external) ---
  if (lower.endsWith(".rs")) {
    if (imp.startsWith("crate::")) {
      const asPath = imp.slice("crate::".length).replace(/::/g, "/").replace(/::\{[^}]*\}/, "");
      return tryCandidates([asPath], RUST_EXTS, fileSet);
    }
    if (imp.startsWith("self::") || imp.startsWith("super::")) {
      const cleaned = imp.replace(/^(self|super)::/, "").replace(/::/g, "/");
      return tryCandidates([joinPath(importerDir, cleaned)], RUST_EXTS, fileSet);
    }
    return null; // external crate
  }

  // --- Java/Kotlin/Scala: import foo.bar.Baz → dots to slashes ---
  if (/\.(java|kt|kts|scala|sc)$/.test(lower)) {
    const parts = imp.replace(/\.\*$/, "").split(".");
    const asPath = parts.join("/");
    return tryCandidates([asPath], JVM_EXTS, fileSet);
  }

  // --- Ruby: require "foo" → relative to root ---
  if (lower.endsWith(".rb")) {
    return tryCandidates([imp, joinPath(importerDir, imp)], RB_EXTS, fileSet);
  }

  // --- PHP: require/include "path" → relative to importer ---
  if (lower.endsWith(".php")) {
    return tryCandidates([joinPath(importerDir, imp), imp], PHP_EXTS, fileSet);
  }

  // --- C#: using foo.Bar → dots to slashes ---
  if (lower.endsWith(".cs")) {
    const asPath = imp.split(".").join("/");
    return tryCandidates([asPath], CS_EXTS, fileSet);
  }

  // --- CSS: @import "foo.css" → relative to importer ---
  if (/\.(css|scss|sass|less|styl)$/.test(lower)) {
    return tryCandidates([joinPath(importerDir, imp), imp], CSS_EXTS, fileSet);
  }

  return null;
}

function computePageRank(
  nodes: string[],
  outAdj: Map<string, string[]>,
  inAdj: Map<string, string[]>,
  iterations = 20,
  damping = 0.85
): Map<string, number> {
  const n = nodes.length;
  const scores = new Map<string, number>();
  for (const node of nodes) scores.set(node, 1 / n);

  const dangling = nodes.filter((node) => (outAdj.get(node) || []).length === 0);

  for (let iter = 0; iter < iterations; iter++) {
    const next = new Map<string, number>();
    let danglingSum = 0;
    for (const d of dangling) danglingSum += scores.get(d) || 0;

    for (const node of nodes) {
      let rank = (1 - damping) / n;
      rank += (damping * danglingSum) / n;

      const inbound = inAdj.get(node) || [];
      for (const src of inbound) {
        const srcOut = (outAdj.get(src) || []).length;
        if (srcOut > 0) {
          rank += (damping * (scores.get(src) || 0)) / srcOut;
        }
      }
      next.set(node, rank);
    }
    for (const [k, v] of next) scores.set(k, v);
  }
  return scores;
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

    const auth = await getAuthenticatedClient(req);
    if (auth instanceof Response) return auth;
    const { client: supabase } = auth;

    const { data: files, error: filesErr } = await supabase
      .from("files")
      .select("id, repo_id, filepath, imports")
      .eq("repo_id", repoId);
    if (filesErr) {
      return new Response(JSON.stringify({ error: filesErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!files || files.length === 0) {
      return new Response(JSON.stringify({ error: "No files found for repo", repo_id: repoId }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const fileRows = files as FileRow[];
    const fileSet = new Set(fileRows.map((f) => f.filepath));

    // Build a basename → [filepath] index for bare-filename import resolution.
    const basenameIndex = new Map<string, string[]>();
    for (const f of fileRows) {
      const base = basenameOf(f.filepath);
      const list = basenameIndex.get(base);
      if (list) list.push(f.filepath);
      else basenameIndex.set(base, [f.filepath]);
    }

    const outAdj = new Map<string, string[]>();
    const inAdj = new Map<string, string[]>();
    for (const f of fileRows) {
      outAdj.set(f.filepath, []);
      inAdj.set(f.filepath, []);
    }

    for (const f of fileRows) {
      const resolved = new Set<string>();
      for (const raw of f.imports || []) {
        const target = resolveImport(raw, f.filepath, fileSet, basenameIndex);
        if (target && target !== f.filepath && fileSet.has(target)) {
          resolved.add(target);
        }
      }
      const outs = Array.from(resolved);
      outAdj.set(f.filepath, outs);
      for (const t of outs) {
        inAdj.get(t)!.push(f.filepath);
      }
    }

    const nodes = fileRows.map((f) => f.filepath);
    const scores = computePageRank(nodes, outAdj, inAdj);

    const updates = fileRows.map((f) => ({
      id: f.id,
      repo_id: f.repo_id,
      filepath: f.filepath,
      imports: f.imports,
      centrality_score: scores.get(f.filepath) || 0,
      in_degree: (inAdj.get(f.filepath) || []).length,
      out_degree: (outAdj.get(f.filepath) || []).length,
    }));

    const { error: updateErr } = await supabase
      .from("files")
      .upsert(updates, { onConflict: "id" });
    if (updateErr) {
      return new Response(JSON.stringify({ error: updateErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Persist resolved edges for graph visualization.
    const pathToId = new Map(fileRows.map((f) => [f.filepath, f.id]));
    const edgeRows: Array<{ repo_id: string; source: string; target: string }> = [];
    const seenEdges = new Set<string>();
    for (const f of fileRows) {
      for (const target of outAdj.get(f.filepath) || []) {
        const targetId = pathToId.get(target);
        if (!targetId) continue;
        const key = `${f.id}:${targetId}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        edgeRows.push({ repo_id: repoId, source: f.id, target: targetId });
      }
    }

    await supabase.from("graph_edges").delete().eq("repo_id", repoId);
    if (edgeRows.length > 0) {
      const EDGE_BATCH = 500;
      for (let i = 0; i < edgeRows.length; i += EDGE_BATCH) {
        await supabase.from("graph_edges").insert(edgeRows.slice(i, i + EDGE_BATCH));
      }
    }

    return new Response(
      JSON.stringify({ repo_id: repoId, files_ranked: updates.length, edges: edgeRows.length, status: "complete" }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
