import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const SUPPORTED_EXTENSIONS = [".js", ".ts", ".jsx", ".tsx", ".py"];

interface FileRow {
  id: string;
  repo_id: string;
  filepath: string;
  imports: string[];
}

/**
 * Resolve a raw import string to an actual filepath within the repo's file set.
 * Returns null for external package imports or unresolvable paths.
 */
function resolveImport(rawImport: string, importerPath: string, fileSet: Set<string>, extDirs: Map<string, boolean>): string | null {
  const imp = rawImport.trim();

  // Python: external packages (no dots, not a local relative module) — skip.
  if (/\.(py)$/.test(importerPath)) {
    // Relative Python import: from . import x / from .. import x / from .mod import y
    if (imp.startsWith(".")) {
      const importerDir = importerPath.includes("/") ? importerPath.slice(0, importerPath.lastIndexOf("/")) : "";
      const parts = imp.split(".");
      const upCount = parts.filter((p) => p === "").length;
      const moduleName = parts.filter((p) => p !== "").join(".");
      let baseDir = importerDir;
      for (let i = 0; i < upCount - 1; i++) {
        baseDir = baseDir.includes("/") ? baseDir.slice(0, baseDir.lastIndexOf("/")) : "";
      }
      const candidate = moduleName ? `${baseDir ? baseDir + "/" : ""}${moduleName.replace(/\./g, "/")}` : baseDir;
      return resolvePyCandidate(candidate, fileSet);
    }
    // Absolute-ish python import: treat as path relative to repo root.
    return resolvePyCandidate(imp.replace(/\./g, "/"), fileSet);
  }

  // JS/TS: skip external (non-relative) imports.
  if (!imp.startsWith(".") && !imp.startsWith("/")) return null;

  const importerDir = importerPath.includes("/") ? importerPath.slice(0, importerPath.lastIndexOf("/")) : "";

  let base: string;
  if (imp.startsWith("/")) {
    base = imp.slice(1);
  } else if (imp.startsWith("./")) {
    base = `${importerDir ? importerDir + "/" : ""}${imp.slice(2)}`;
  } else if (imp.startsWith("../")) {
    let dir = importerDir;
    let rest = imp;
    while (rest.startsWith("../")) {
      dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
      rest = rest.slice(3);
    }
    base = `${dir ? dir + "/" : ""}${rest}`;
  } else {
    base = `${importerDir ? importerDir + "/" : ""}${imp}`;
  }

  return resolveJsCandidate(base, fileSet);
}

function resolveJsCandidate(base: string, fileSet: Set<string>): string | null {
  const tries: string[] = [];
  for (const ext of SUPPORTED_EXTENSIONS) {
    tries.push(base + ext);
    tries.push(`${base}/index${ext}`);
  }
  for (const t of tries) {
    if (fileSet.has(t)) return t;
  }
  return null;
}

function resolvePyCandidate(base: string, fileSet: Set<string>): string | null {
  const tries = [`${base}.py`, `${base}/__init__.py`];
  for (const t of tries) {
    if (fileSet.has(t)) return t;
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

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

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

    const outAdj = new Map<string, string[]>();
    const inAdj = new Map<string, string[]>();
    for (const f of fileRows) {
      outAdj.set(f.filepath, []);
      inAdj.set(f.filepath, []);
    }

    for (const f of fileRows) {
      const resolved = new Set<string>();
      for (const raw of f.imports || []) {
        const target = resolveImport(raw, f.filepath, fileSet, new Map());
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

    return new Response(
      JSON.stringify({ repo_id: repoId, files_ranked: updates.length, status: "complete" }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
