import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const HF_MODEL = "sentence-transformers/all-MiniLM-L6-v2";
const HF_API = `https://router.huggingface.co/hf-inference/models/${HF_MODEL}/pipeline/feature-extraction`;
const MAX_TEXT_CHARS = 2000;
const MAX_CHUNK_CHARS = 800;
const MAX_ISSUE_CHARS = 1500;
const MAX_CODE_BLOCK_CHARS = 1200;
const MAX_TOTAL_CODE_CHARS = 12000;

// Stage 4 uses a stronger model, configurable via env. Falls back to the same model as chat.
const FIX_MODEL = Deno.env.get("ISSUE_SOLVER_FIX_MODEL") || "openai/gpt-oss-120b";
const EXPLAIN_MODEL = Deno.env.get("ISSUE_SOLVER_EXPLAIN_MODEL") || "openai/gpt-oss-120b";

interface MatchChunk {
  id: string;
  filepath: string;
  name: string | null;
  start_line: number;
  end_line: number;
  code: string;
  chunk_type: string;
  centrality_score: number;
}

interface FileRow {
  id: string;
  filepath: string;
  centrality_score: number;
  in_degree: number;
  out_degree: number;
}

interface GraphEdge {
  source: string;
  target: string;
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

async function embedText(text: string, apiKey: string): Promise<number[]> {
  const res = await fetch(HF_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ inputs: [text.slice(0, MAX_TEXT_CHARS)], options: { wait_for_model: true } }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`HF embedding failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  const data = await res.json();
  const entry = (data as unknown[])[0] as number[] | number[][];
  if (!entry || entry.length === 0) return new Array(384).fill(0);
  const isTokenLevel = Array.isArray(entry[0]);
  const pooled = isTokenLevel ? meanPoolTokens(entry as number[][]) : (entry as number[]);
  return l2Normalize(pooled);
}

function vectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}

async function callLLM(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
  model: string,
  maxTokens = 2048
): Promise<string> {
  const { content } = await callLLMWithMeta(systemPrompt, userPrompt, apiKey, model, maxTokens);
  return content;
}

// Like callLLM, but also exposes finish_reason so callers can detect when
// the model's response was cut off by the token limit ("length") rather
// than completing naturally ("stop"). This matters a lot for diff
// generation: a truncated diff's existing lines can still match the real
// file content perfectly fine (it's just missing its ending), so
// content-matching validation alone does not catch truncation — it needs
// to be checked separately, and as early as possible, so a broken diff
// never reaches the user for approval in the first place.
// Groq's TPM (tokens-per-minute) rate limit is per-org, shared across every
// call this function makes (Locate's explanation call and Fix's diff
// generation, including its own retries) within the same rolling minute.
// Groq's 429 response tells us exactly how long to wait — parsed from
// either the Retry-After header or, if absent, the "Please try again in
// Ns" text in the error body — so we wait that long and retry automatically
// instead of failing the whole request over what's usually a very short,
// self-resolving wait.
const MAX_RATE_LIMIT_RETRIES = 2;

function parseRetryDelaySeconds(res: Response, bodyText: string): number {
  const headerVal = res.headers.get("retry-after");
  if (headerVal) {
    const n = parseFloat(headerVal);
    if (!isNaN(n)) return n;
  }
  const match = bodyText.match(/try again in\s+([\d.]+)s/i);
  if (match) return parseFloat(match[1]);
  return 5; // fallback if we can't parse a suggested delay
}

async function callLLMWithMeta(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
  model: string,
  maxTokens = 2048
): Promise<{ content: string; finishReason: string | null }> {
  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt++) {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_completion_tokens: maxTokens,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
    });

    if (res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
      const bodyText = await res.text();
      const waitSeconds = parseRetryDelaySeconds(res, bodyText);
      console.log(`[callLLM] rate limited (429), waiting ${waitSeconds.toFixed(1)}s before retry ${attempt + 1}/${MAX_RATE_LIMIT_RETRIES}`);
      await new Promise((r) => setTimeout(r, Math.ceil(waitSeconds * 1000) + 500)); // +500ms safety margin
      continue;
    }

    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`LLM API failed (${res.status}): ${detail.slice(0, 300)}`);
    }
    const data = await res.json();
    return {
      content: data.choices?.[0]?.message?.content || "",
      finishReason: data.choices?.[0]?.finish_reason ?? null,
    };
  }
  throw new Error("LLM API failed: exceeded rate-limit retries");
}

// ─── propose_fix helpers (Stage 4) ──────────────────────────────────────

const MAX_FULL_FILE_CHARS = 12000;
const MAX_IMPORT_BLOCK_LINES = 60;
const DIFF_VALIDATION_THRESHOLD = 0.4;

interface FixChunkRow {
  filepath: string;
  name: string | null;
  start_line: number;
  end_line: number;
  code: string;
  chunk_type: string;
}

function reconstructFile(chunks: FixChunkRow[]): string {
  const sorted = [...chunks].sort((a, b) => a.start_line - b.start_line);
  const parts: string[] = [];
  let expectedLine = 1;
  for (const c of sorted) {
    if (c.start_line > expectedLine) {
      parts.push(`// ... (lines ${expectedLine}-${c.start_line - 1} not available) ...`);
    }
    parts.push(c.code);
    expectedLine = c.end_line + 1;
  }
  return parts.join("\n");
}

async function fetchRealFileContent(
  githubUrl: string,
  filepath: string
): Promise<string | null> {
  try {
    const u = new URL(githubUrl.trim());
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repoName = parts[1].replace(/\.git$/, "");
    const branch = parts[3] && parts[2] === "tree" ? encodeURIComponent(parts.slice(3).join("/")) : "HEAD";
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repoName}/${branch}/${filepath}`;
    const res = await fetch(rawUrl, {
      headers: Deno.env.get("GITHUB_TOKEN") ? { Authorization: `Bearer ${Deno.env.get("GITHUB_TOKEN")}` } : {},
    });
    if (!res.ok) {
      console.log(`[propose_fix] fetchRealFileContent: ${filepath} returned ${res.status}, will fall back to chunk reconstruction`);
      return null;
    }
    return await res.text();
  } catch (e) {
    console.log(`[propose_fix] fetchRealFileContent: ${filepath} failed (${e instanceof Error ? e.message : String(e)}), will fall back to chunk reconstruction`);
    return null;
  }
}

function extractImportBlock(fileContent: string): string {
  const lines = fileContent.split("\n");
  const importLines: string[] = [];
  let blankStreak = 0;
  for (const line of lines) {
    if (importLines.length >= MAX_IMPORT_BLOCK_LINES) break;
    const trimmed = line.trim();
    if (trimmed === "") { blankStreak++; continue; }
    const isImport = /^\s*(import\s|require\s*\(|from\s+['"]|#include\s|using\s|export\s+(?:default\s+)?(?:function|class|const|let|var)\s)/.test(line)
      || /^\s*['"][^'"]+['"]\s*$/.test(trimmed)
      || /^\s*export\s+\{/.test(trimmed)
      || /^\s*\}\s*from\s+['"]/.test(trimmed);
    if (isImport || blankStreak < 2) {
      importLines.push(line);
      blankStreak = 0;
    } else {
      break;
    }
  }
  return importLines.join("\n");
}

function extractDiffPaths(diff: string): { oldPath: string | null; newPath: string | null } {
  const lines = diff.split("\n");
  let oldPath: string | null = null;
  let newPath: string | null = null;
  for (const line of lines) {
    if (line.startsWith("--- ")) {
      oldPath = line.slice(4).trim().replace(/^a\//, "").replace(/^b\//, "");
    }
    if (line.startsWith("+++ ")) {
      newPath = line.slice(4).trim().replace(/^a\//, "").replace(/^b\//, "");
    }
    if (oldPath && newPath) break;
  }
  return { oldPath, newPath };
}

function validateDiffAgainstFile(diff: string, fileContent: string): { valid: boolean; matchRatio: number; unmatchedSample: string[] } {
  const fileLines = fileContent.split("\n").map((l) => l.trim());
  const fileLineSet = new Set(fileLines);
  const diffLines = diff.split("\n");
  let contextOrRemoved = 0;
  let matched = 0;
  const unmatched: string[] = [];

  for (const line of diffLines) {
    if (line.startsWith("@@") || line.startsWith("---") || line.startsWith("+++") || line.startsWith("diff ") || line.startsWith("index ") || line.length === 0) continue;
    if (line.startsWith(" ") || (line.startsWith("-") && !line.startsWith("---"))) {
      const content = line.slice(1).trim();
      if (!content) continue;
      contextOrRemoved++;
      if (fileLineSet.has(content)) {
        matched++;
      } else {
        unmatched.push(content);
      }
    }
  }

  if (contextOrRemoved === 0) return { valid: true, matchRatio: 1, unmatchedSample: [] };
  const matchRatio = matched / contextOrRemoved;
  const valid = matchRatio >= DIFF_VALIDATION_THRESHOLD;
  return { valid, matchRatio, unmatchedSample: unmatched.slice(0, 5) };
}

function correctDiffPaths(diff: string, realPath: string): string {
  return diff
    .replace(/^--- .+$/m, `--- a/${realPath}`)
    .replace(/^\+\+\+ .+$/m, `+++ b/${realPath}`);
}

// LLMs don't always strictly follow the requested fence style, so match
// either the instructed ~~~diff or the more common ```diff, whichever the
// model actually used.
const DIFF_BLOCK_RE = /(?:```|~~~)diff\n([\s\S]*?)(?:```|~~~)/;
const REASONING_RE = /##\s*Reasoning\s*\n([\s\S]*?)$/;

// ─── Hunk-aware apply-check (ported from github-action's real applier) ────
// validateDiffAgainstFile above only checks that each individual line
// EXISTS somewhere in the file — it doesn't check that the hunk's lines
// are in the correct SEQUENTIAL order relative to each other, which is
// exactly what github-action's real applier requires at commit time. A
// diff can pass validateDiffAgainstFile (every line individually real)
// and still fail to apply (the lines aren't in that order at that spot),
// which is exactly what happened: the applier caught it, but only at
// Fork & Push — several steps after the user already approved it. Running
// the SAME check here means a diff that can't actually apply is caught
// and retried before it's ever shown for approval.
interface DiffHunk {
  oldStart: number | null;
  lines: { marker: " " | "+" | "-"; text: string }[];
}
interface DiffFileSection {
  filepath: string;
  hunks: DiffHunk[];
}

function parseDiffSectionsForCheck(diff: string): DiffFileSection[] {
  const lines = diff.split("\n");
  const sections: DiffFileSection[] = [];
  let i = 0;
  while (i < lines.length) {
    let minusIdx = -1;
    for (let j = i; j < lines.length; j++) {
      if (lines[j].startsWith("--- ")) { minusIdx = j; break; }
    }
    if (minusIdx === -1) break;
    const plusIdx = minusIdx + 1;
    if (plusIdx >= lines.length || !lines[plusIdx].startsWith("+++ ")) { i = minusIdx + 1; continue; }
    let filepath = lines[plusIdx].slice(4).trim();
    if (filepath.startsWith("b/")) filepath = filepath.slice(2);
    i = plusIdx + 1;
    const hunks: DiffHunk[] = [];
    let currentHunk: DiffHunk | null = null;
    while (i < lines.length) {
      const line = lines[i];
      if (line.startsWith("--- ") || line.startsWith("diff ")) break;
      const m = line.match(/^@@(?:\s*-(\d+))?/);
      if (m) {
        if (currentHunk) hunks.push(currentHunk);
        currentHunk = { oldStart: m[1] ? parseInt(m[1], 10) : null, lines: [] };
        i++; continue;
      }
      if (currentHunk) {
        if (line.startsWith(" ")) currentHunk.lines.push({ marker: " ", text: line.slice(1) });
        else if (line.startsWith("+")) currentHunk.lines.push({ marker: "+", text: line.slice(1) });
        else if (line.startsWith("-")) currentHunk.lines.push({ marker: "-", text: line.slice(1) });
      }
      i++;
    }
    if (currentHunk) hunks.push(currentHunk);
    sections.push({ filepath, hunks });
  }
  return sections;
}

const CHECK_SEARCH_WINDOW = 15;

function tryApplyHunks(original: string, hunks: DiffHunk[]): { ok: boolean; error?: string } {
  const originalLines = original.split("\n");
  let origIdx = 0;
  for (const hunk of hunks) {
    const firstAnchor = hunk.lines.find((l) => l.marker !== "+");
    let matchIdx = -1;
    if (!firstAnchor) {
      const claimedIdx = hunk.oldStart !== null ? hunk.oldStart - 1 : origIdx;
      matchIdx = Math.max(origIdx, Math.min(claimedIdx, originalLines.length));
    } else if (hunk.oldStart !== null) {
      const claimedIdx = hunk.oldStart - 1;
      const searchStart = Math.max(origIdx, claimedIdx - CHECK_SEARCH_WINDOW);
      const searchEnd = Math.min(originalLines.length, claimedIdx + CHECK_SEARCH_WINDOW);
      for (let k = searchStart; k < searchEnd; k++) { if (originalLines[k] === firstAnchor.text) { matchIdx = k; break; } }
      if (matchIdx === -1) { for (let k = origIdx; k < originalLines.length; k++) { if (originalLines[k] === firstAnchor.text) { matchIdx = k; break; } } }
    } else {
      for (let k = origIdx; k < originalLines.length; k++) { if (originalLines[k] === firstAnchor.text) { matchIdx = k; break; } }
    }
    if (matchIdx === -1) {
      return { ok: false, error: `could not locate a hunk anchored on "${firstAnchor?.text.slice(0, 100) ?? ""}"` };
    }
    origIdx = matchIdx;
    for (const hLine of hunk.lines) {
      if (hLine.marker === " " || hLine.marker === "-") {
        if (originalLines[origIdx] !== hLine.text) {
          return {
            ok: false,
            error: `at original line ${origIdx + 1}, file has "${(originalLines[origIdx] ?? "<end of file>").slice(0, 100)}" but the diff expected "${hLine.text.slice(0, 100)}" there`,
          };
        }
        origIdx++;
      }
    }
  }
  return { ok: true };
}

// Checks whether a diff would actually apply cleanly against the real file
// contents already fetched for this request. Returns a description of the
// first failure found, or null if every file's hunks apply successfully.
function checkDiffApplies(diff: string, fileContents: Map<string, string>): string | null {
  const sections = parseDiffSectionsForCheck(diff);
  for (const section of sections) {
    const original = fileContents.get(section.filepath);
    if (original === undefined) continue; // file not in our fetched set — can't check, don't block on it
    if (section.hunks.length === 0) {
      return `${section.filepath}: could not parse any hunks from the diff (malformed "@@" header)`;
    }
    const result = tryApplyHunks(original, section.hunks);
    if (!result.ok) {
      return `${section.filepath}: ${result.error}`;
    }
  }
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const action: string | undefined = body.action;
    const sessionId: string | undefined = body.session_id;

    const hfKey = Deno.env.get("HUGGINGFACE_API_KEY");
    const groqKey = Deno.env.get("GROQ_API_KEY");
    if (!hfKey) {
      return new Response(JSON.stringify({ error: "HUGGINGFACE_API_KEY secret not configured" }), {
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

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // ─── Action: create_session ───────────────────────────────────────────
    if (action === "create_session") {
      const { repo_id, github_url, issue_number, issue_text } = body;
      if (!repo_id || !github_url) {
        return new Response(JSON.stringify({ error: "repo_id and github_url are required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Pre-check: verify the repo has embedded chunks before creating a session.
      const { count: embeddedCount, error: embErr } = await supabase
        .from("chunks")
        .select("id", { count: "exact", head: true })
        .eq("repo_id", repo_id)
        .not("embedding", "is", null);
      if (embErr) {
        console.error(`[create_session] failed to check embedded chunks for repo_id=${repo_id}: ${embErr.message}`);
      }
      if ((embeddedCount ?? 0) === 0) {
        const msg = `This repository has no embedded code chunks (repo_id: ${repo_id}). The analysis pipeline (analyze → chunk → embed) may not have completed, or the embedding step failed. Please re-analyze the repo and try again.`;
        console.error(`[create_session] ${msg}`);
        return new Response(JSON.stringify({ error: msg }), {
          status: 422,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      console.log(`[create_session] repo_id=${repo_id} has ${embeddedCount} embedded chunks — proceeding`);

      let finalIssueText = issue_text || "";

      // If issue_number provided, fetch from GitHub API
      if (issue_number && github_url) {
        try {
          const u = new URL(github_url.trim());
          const parts = u.pathname.split("/").filter(Boolean);
          const owner = parts[0];
          const repo = parts[1].replace(/\.git$/, "");
          const issueRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/issues/${issue_number}`, {
            headers: {
              Accept: "application/vnd.github+json",
              "User-Agent": "codemap",
              ...(Deno.env.get("GITHUB_TOKEN") ? { Authorization: `Bearer ${Deno.env.get("GITHUB_TOKEN")}` } : {}),
            },
          });
          if (issueRes.ok) {
            const issueJson = await issueRes.json();
            finalIssueText = `${issueJson.title || ""}\n\n${issueJson.body || ""}`.trim();
          }
        } catch {
          // If GitHub fetch fails, fall back to whatever issue_text was provided
        }
      }

      const { data: session, error: sessionErr } = await supabase
        .from("issue_solver_sessions")
        .insert({
          repo_id,
          github_url,
          issue_number: issue_number || null,
          issue_text: finalIssueText,
          stage: "locate",
        })
        .select()
        .single();

      if (sessionErr || !session) {
        return new Response(JSON.stringify({ error: sessionErr?.message || "Failed to create session" }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ session }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── Action: locate (Stage 3) ─────────────────────────────────────────
    if (action === "locate") {
      if (!sessionId) {
        return new Response(JSON.stringify({ error: "session_id is required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: session, error: sessionErr } = await supabase
        .from("issue_solver_sessions")
        .select("*")
        .eq("id", sessionId)
        .maybeSingle();

      if (sessionErr || !session) {
        return new Response(JSON.stringify({ error: "Session not found" }), {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const issueText = session.issue_text;
      if (!issueText) {
        return new Response(JSON.stringify({ error: "No issue text found for this session" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Pre-check: does this repo have embedded chunks at all?
      const { data: chunkStats, error: chunkStatsErr } = await supabase
        .from("chunks")
        .select("id", { count: "exact", head: true })
        .eq("repo_id", session.repo_id)
        .is("embedding", null);
      const { count: embeddedCount } = await supabase
        .from("chunks")
        .select("id", { count: "exact", head: true })
        .eq("repo_id", session.repo_id)
        .not("embedding", "is", null);
      console.log(`[locate] session=${sessionId} repo_id=${session.repo_id} issue_text_len=${issueText.length} total_chunks_null_emb=${chunkStats?.count ?? "?"} embedded=${embeddedCount ?? 0}`);
      if (chunkStatsErr) {
        console.error(`[locate] chunk stats query failed: ${chunkStatsErr.message}`);
      }
      if ((embeddedCount ?? 0) === 0) {
        const msg = `No embedded code chunks found for this repository (repo_id: ${session.repo_id}). The repo may need to be re-analyzed, or the embedding step may have failed. Run the full analysis pipeline (analyze → build graph → chunk → embed) and try again.`;
        console.error(`[locate] ${msg}`);
        return new Response(JSON.stringify({ error: msg }), {
          status: 422,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Embed the issue text
      let issueEmbedding: number[];
      try {
        issueEmbedding = await embedText(issueText, hfKey);
      } catch (embErr) {
        console.error(`[locate] embedText failed for session=${sessionId}: ${embErr.message}`);
        return new Response(JSON.stringify({ error: `Failed to embed issue text: ${embErr.message}` }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const embNorm = Math.sqrt(issueEmbedding.reduce((a, b) => a + b * b, 0));
      console.log(`[locate] issue embedding dim=${issueEmbedding.length} norm=${embNorm.toFixed(4)}`);
      if (embNorm < 0.001) {
        console.error(`[locate] issue embedding is near-zero — embedding API may have returned an empty vector`);
        return new Response(JSON.stringify({ error: "Issue text embedding produced a zero vector. The embedding service may be unavailable." }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // RAG retrieval: find most relevant code chunks (keep small to stay under TPM)
      const { data: matches, error: matchErr } = await supabase.rpc("match_chunks", {
        p_repo_id: session.repo_id,
        p_embedding: vectorLiteral(issueEmbedding),
        p_limit: 4,
      });

      if (matchErr) {
        console.error(`[locate] match_chunks RPC failed for repo_id=${session.repo_id}: ${matchErr.message}`);
        return new Response(JSON.stringify({ error: `Search failed: ${matchErr.message}` }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const chunks = (matches || []) as MatchChunk[];
      console.log(`[locate] match_chunks returned ${chunks.length} chunks for repo_id=${session.repo_id}`);
      if (chunks.length === 0) {
        const msg = `Semantic search returned no results despite ${embeddedCount} embedded chunks existing for this repo. This may indicate a vector dimension mismatch or a corrupted embedding index.`;
        console.error(`[locate] ${msg}`);
        return new Response(JSON.stringify({ error: msg }), {
          status: 422,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Fetch files + edges for graph context
      const { data: files } = await supabase
        .from("files")
        .select("id, filepath, centrality_score, in_degree, out_degree")
        .eq("repo_id", session.repo_id);
      const { data: edges } = await supabase
        .from("graph_edges")
        .select("source, target")
        .eq("repo_id", session.repo_id);

      const fileRows = (files || []) as FileRow[];
      const graphEdges = (edges || []) as GraphEdge[];
      console.log(`[locate] graph context: ${fileRows.length} files, ${graphEdges.length} edges for repo_id=${session.repo_id}`);
      const fileMap = new Map(fileRows.map((f) => [f.id, f]));
      const fileByPath = new Map(fileRows.map((f) => [f.filepath, f]));
      const maxScore = Math.max(...fileRows.map((f) => f.centrality_score), 0.0001);

      // Build graph context for the implicated files
      const graphContextParts: string[] = [];
      const seenGraphPaths = new Set<string>();
      for (const chunk of chunks) {
        if (seenGraphPaths.has(chunk.filepath)) continue;
        const file = fileByPath.get(chunk.filepath);
        if (!file) continue;
        seenGraphPaths.add(chunk.filepath);
        const fileId = file.id;
        const dependents = graphEdges.filter((e) => e.target === fileId).map((e) => fileMap.get(e.source)?.filepath).filter(Boolean);
        const imports = graphEdges.filter((e) => e.source === fileId).map((e) => fileMap.get(e.target)?.filepath).filter(Boolean);
        const centralityPct = ((file.centrality_score / maxScore) * 100).toFixed(1);
        graphContextParts.push(
          `File: ${file.filepath}\n` +
          `  Centrality: ${file.centrality_score.toFixed(4)} (${centralityPct}% of max), in-degree: ${file.in_degree}, out-degree: ${file.out_degree}\n` +
          `  Files that depend on this: ${dependents.length > 0 ? dependents.join(", ") : "none"}\n` +
          `  Files this depends on: ${imports.length > 0 ? imports.join(", ") : "none"}`
        );
      }

      const contextBlocks = chunks
        .map((c, i) =>
          `--- Context ${i + 1}: ${c.filepath}${c.name ? ` (${c.chunk_type}: ${c.name})` : ""} [lines ${c.start_line}-${c.end_line}] ---\n${c.code.slice(0, MAX_CHUNK_CHARS)}`
        )
        .join("\n\n");

      const systemPrompt =
        "You are CodeMap's issue analyzer. You locate the files and functions implicated in a reported issue and explain the root cause in plain English. " +
        "Your explanation must be grounded in the provided code context and dependency graph data — do not guess. " +
        "For each implicated file, state: which file/function is involved, why it's relevant (grounded in the graph — e.g. centrality, what depends on it, what it depends on), and what's likely wrong. " +
        "Format your response as markdown with clear sections per file.";

      const trimmedIssue = issueText.slice(0, MAX_ISSUE_CHARS);
      const userPrompt =
        `## Issue Description\n${trimmedIssue}\n\n` +
        `## Retrieved Code Chunks (ranked by semantic similarity to the issue)\n${contextBlocks}\n\n` +
        `## Dependency Graph Context\n${graphContextParts.join("\n\n").slice(0, 1500)}\n\n` +
        `## Task\nIdentify which file(s) and function(s) are implicated in this issue. For each, explain why it's relevant (cite graph data: centrality, dependents, imports) and what's likely wrong. Be specific and concise.`;

      const explanation = await callLLM(systemPrompt, userPrompt, groqKey, EXPLAIN_MODEL);

      const analysis = {
        explanation,
        implicated_files: chunks.map((c) => ({
          filepath: c.filepath,
          name: c.name,
          start_line: c.start_line,
          end_line: c.end_line,
          chunk_type: c.chunk_type,
        })),
        graph_context: graphContextParts,
      };

      await supabase
        .from("issue_solver_sessions")
        .update({ analysis, stage: "fix", updated_at: new Date().toISOString() })
        .eq("id", sessionId);

      return new Response(JSON.stringify({ analysis }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── Action: propose_fix (Stage 4) ────────────────────────────────────
    if (action === "propose_fix") {
      if (!sessionId) {
        return new Response(JSON.stringify({ error: "session_id is required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: session, error: sessionErr } = await supabase
        .from("issue_solver_sessions")
        .select("*")
        .eq("id", sessionId)
        .maybeSingle();

      if (sessionErr || !session) {
        return new Response(JSON.stringify({ error: "Session not found" }), {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      if (!session.analysis) {
        return new Response(JSON.stringify({ error: "Must run locate (Stage 3) before proposing a fix" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const feedback: string | undefined = body.feedback;

      // Re-retrieve ALL chunks for the implicated files, ordered by line number
      const implicatedFiles = (session.analysis as {
        implicated_files?: { filepath: string; start_line: number; end_line: number }[];
      }).implicated_files || [];
      const filePaths = implicatedFiles.map((f) => f.filepath);
      console.log(`[propose_fix] session=${sessionId} repo_id=${session.repo_id} implicated_files=${JSON.stringify(filePaths)}`);

      const { data: matchingFiles, error: filesLookupErr } = await supabase
        .from("files")
        .select("id, filepath")
        .eq("repo_id", session.repo_id)
        .in("filepath", filePaths);

      if (filesLookupErr) {
        console.error(`[propose_fix] files lookup failed: ${filesLookupErr.message}`);
      }
      const fileIdToPath = new Map(
        ((matchingFiles || []) as { id: string; filepath: string }[]).map((f) => [f.id, f.filepath])
      );
      const fileIds = [...fileIdToPath.keys()];
      console.log(`[propose_fix] resolved ${fileIds.length} file ids for ${filePaths.length} implicated filepaths`);

      const { data: fileChunks, error: chunksErr } = await supabase
        .from("chunks")
        .select("file_id, name, start_line, end_line, code, chunk_type")
        .eq("repo_id", session.repo_id)
        .in("file_id", fileIds)
        .order("file_id", { ascending: true })
        .order("start_line", { ascending: true });

      if (chunksErr) {
        console.error(`[propose_fix] chunks fetch failed: ${chunksErr.message}`);
      }

      const allChunks: FixChunkRow[] = ((fileChunks || []) as { file_id: string; name: string | null; start_line: number; end_line: number; code: string; chunk_type: string }[])
        .map((c) => ({
          filepath: fileIdToPath.get(c.file_id) || "",
          name: c.name,
          start_line: c.start_line,
          end_line: c.end_line,
          code: c.code,
          chunk_type: c.chunk_type,
        }))
        .filter((c) => c.filepath !== "");
      console.log(`[propose_fix] fetched ${allChunks.length} chunks across ${filePaths.length} files`);

      // Group chunks by filepath
      const chunksByFile = new Map<string, FixChunkRow[]>();
      for (const c of allChunks) {
        if (!chunksByFile.has(c.filepath)) chunksByFile.set(c.filepath, []);
        chunksByFile.get(c.filepath)!.push(c);
      }

      const issueText = session.issue_text;
      const analysisData = session.analysis as { explanation?: string };
      const explanation = analysisData.explanation || "";

      const codeBlocks: string[] = [];
      let totalCodeChars = 0;
      const fileContents = new Map<string, string>();

      const matchedRangeByPath = new Map<string, { start_line: number; end_line: number }>();
      for (const f of implicatedFiles) {
        if (!matchedRangeByPath.has(f.filepath)) {
          matchedRangeByPath.set(f.filepath, { start_line: f.start_line, end_line: f.end_line });
        }
      }

      const MAX_FILES_FOR_FIX = 3;
      const orderedPaths = [...new Set(filePaths)].filter((p) => chunksByFile.has(p)).slice(0, MAX_FILES_FOR_FIX);
      const filesToProcess: [string, FixChunkRow[]][] = orderedPaths.map((p) => [p, chunksByFile.get(p)!]);

      const MIN_RESERVED_PER_FILE = 600;
      const totalReserve = Math.min(
        filesToProcess.length * MIN_RESERVED_PER_FILE,
        MAX_TOTAL_CODE_CHARS
      );

      for (const [filepath, chunks] of filesToProcess) {
        if (totalCodeChars >= MAX_TOTAL_CODE_CHARS) {
          console.log(`[propose_fix] hit MAX_TOTAL_CODE_CHARS limit, skipping remaining files`);
          break;
        }

        const fetched = await fetchRealFileContent(session.github_url, filepath);
        const reconstructed = fetched ?? reconstructFile(chunks);
        if (fetched) {
          console.log(`[propose_fix] ${filepath}: using real file content fetched from GitHub (${fetched.length} chars)`);
        } else {
          console.log(`[propose_fix] ${filepath}: GitHub fetch unavailable, using chunk reconstruction as fallback`);
        }
        fileContents.set(filepath, reconstructed);
        const remainingFilesAfterThis = filesToProcess.length - (filesToProcess.findIndex(([p]) => p === filepath) + 1);
        const reserveForLaterFiles = Math.min(remainingFilesAfterThis * MIN_RESERVED_PER_FILE, totalReserve);
        const remaining = Math.max(0, MAX_TOTAL_CODE_CHARS - totalCodeChars - reserveForLaterFiles);

        if (reconstructed.length <= MAX_FULL_FILE_CHARS && reconstructed.length <= remaining) {
          codeBlocks.push(
            `=== FILE: ${filepath} (full content, ${reconstructed.split("\n").length} lines) ===\n` +
            `${reconstructed}`
          );
          totalCodeChars += reconstructed.length;
          console.log(`[propose_fix] ${filepath}: sent full file (${reconstructed.length} chars)`);
        } else {
          // The file is too large to send whole. Send a CONTIGUOUS window
          // of the real file around the matched region, plus the import
          // block. This is critical: sending fragmented stored chunks
          // (with "lines X-Y not available" gaps between them) leaves the
          // LLM without the surrounding context it needs to anchor a diff
          // — it literally cannot see the lines around the change site,
          // so it can't produce context lines that match the real file.
          // A contiguous window with real line numbers gives the LLM
          // exactly what it needs to produce an applicable diff.
          const importBlock = extractImportBlock(reconstructed);
          const importSection = importBlock
            ? `--- ${filepath} (imports/declarations, top of file, VERBATIM) ---\n${importBlock}\n`
            : "";

          const matchedRange = matchedRangeByPath.get(filepath);
          const fileLines = reconstructed.split("\n");

          // Determine the contiguous window around the matched region.
          // If we have real file content, extract a generous window;
          // if not (chunk reconstruction fallback), the line numbers
          // won't be reliable, so fall back to the old chunk approach.
          let windowSection = "";
          let windowChars = importBlock.length;

          if (fetched && matchedRange) {
            // Pad the matched region with context lines on both sides.
            // Use up to ~40% of remaining budget for context padding so
            // the LLM sees surrounding code, but don't starve other files.
            const contextBudget = Math.floor(remaining * 0.4);
            const matchLen = matchedRange.end_line - matchedRange.start_line + 1;
            const padding = Math.max(0, Math.floor((contextBudget - matchLen) / 2));
            const windowStart = Math.max(0, matchedRange.start_line - 1 - padding);
            const windowEnd = Math.min(fileLines.length, matchedRange.end_line + padding);
            const windowLines = fileLines.slice(windowStart, windowEnd);
            // Prefix each line with its real line number so the LLM can
            // produce @@ hunk headers with correct line numbers.
            const numbered = windowLines.map((l, idx) => {
              const lineNum = windowStart + idx + 1;
              return `${String(lineNum).padStart(4, " ")}  ${l}`;
            });
            windowSection = `--- ${filepath} [contiguous window, lines ${windowStart + 1}-${windowEnd}, REAL file content with line numbers] ---\n${numbered.join("\n")}`;
            windowChars += windowSection.length;
            console.log(`[propose_fix] ${filepath}: sent contiguous window lines ${windowStart + 1}-${windowEnd} (${windowChars} chars) around matched region ${matchedRange.start_line}-${matchedRange.end_line}`);
          } else if (fetched && !matchedRange) {
            // No specific matched range — send the first N lines of the
            // real file (imports + top of file body) as a window.
            const windowEnd = Math.min(fileLines.length, Math.floor(remaining / 80));
            const windowLines = fileLines.slice(0, windowEnd);
            const numbered = windowLines.map((l, idx) => {
              const lineNum = idx + 1;
              return `${String(lineNum).padStart(4, " ")}  ${l}`;
            });
            windowSection = `--- ${filepath} [contiguous window, lines 1-${windowEnd}, REAL file content with line numbers] ---\n${numbered.join("\n")}`;
            windowChars += windowSection.length;
            console.log(`[propose_fix] ${filepath}: no matched range, sent top ${windowEnd} lines (${windowChars} chars)`);
          } else {
            // Fallback: chunk reconstruction (line numbers unreliable).
            // Send the chunks we have, prioritizing the matched region.
            const isMatched = (c: FixChunkRow) =>
              matchedRange && c.start_line <= matchedRange.end_line && c.end_line >= matchedRange.start_line;
            const orderedChunks = matchedRange
              ? [...chunks].sort((a, b) => (isMatched(b) ? 1 : 0) - (isMatched(a) ? 1 : 0))
              : chunks;

            const chunkSections: string[] = [];
            let chunkChars = importBlock.length;
            let includedMatchedChunk = false;
            for (const c of orderedChunks) {
              if (chunkChars >= remaining) break;
              const chunkText = c.code.slice(0, Math.min(MAX_CODE_BLOCK_CHARS, remaining - chunkChars));
              chunkSections.push(
                `--- ${filepath} [lines ${c.start_line}-${c.end_line}] (${c.chunk_type}: ${c.name || "anonymous"}) ---\n${chunkText}`
              );
              chunkChars += chunkText.length;
              if (isMatched(c)) includedMatchedChunk = true;
            }
            if (matchedRange && !includedMatchedChunk) {
              console.log(`[propose_fix] WARNING: ${filepath} — matched region (lines ${matchedRange.start_line}-${matchedRange.end_line}) did NOT fit in budget even with priority ordering`);
            }
            windowSection = chunkSections.join("\n\n");
            windowChars = chunkChars;
            console.log(`[propose_fix] ${filepath}: chunk reconstruction fallback, sent import block (${importBlock.length} chars) + ${chunkSections.length} chunks (${chunkChars} chars total), matched region included: ${includedMatchedChunk}`);
          }

          codeBlocks.push(
            `=== FILE: ${filepath} (partial — imports + contiguous window around the relevant region) ===\n` +
            `${importSection}\n${windowSection}`
          );
          totalCodeChars += windowChars;
        }
      }

      const systemPrompt =
        "You are CodeMap's fix generator. You produce a concrete patch to fix a reported issue. " +
        "Output a unified diff (git diff format) that can be applied to the affected file(s). " +
        "The diff must be syntactically valid and minimal — change only what's needed to fix the issue.\n\n" +
        "CRITICAL RULES:\n" +
        "1. The --- and +++ headers in your diff MUST use the EXACT file path shown in the code context above (e.g. '--- a/path/to/file.tsx' and '+++ b/path/to/file.tsx'). Do NOT abbreviate, guess, or invent file paths.\n" +
        "2. Every context line (lines starting with a space) and every removed line (lines starting with -) in your diff MUST match the real file content shown above, character for character. Do NOT paraphrase, reconstruct, or invent existing code.\n" +
        "3. Do NOT use placeholder text like '...' or '/* rest of code */' inside any code line of the diff. Every line must be complete, real, applicable code.\n" +
        "4. Only add (+) lines that are genuinely new. Only remove (-) lines that verbatim exist in the file. Context lines (space prefix) must be copied exactly from the source.\n" +
        "5. If you need to reference existing imports, declarations, or state variables, look at the actual code provided above — do not guess what might be there.\n" +
        "6. The code context may include line numbers (as '  NNN  content' format). Use these line numbers to produce correct @@ hunk headers. The @@ header's first number is the starting line in the original file, the second is the number of lines in the original (context + removed). Strip the line number prefix when writing diff lines — diff lines start with ' ', '+', or '-', not with a number.\n" +
        "7. If the code context shows a CONTIGUOUS WINDOW of the file (not the full file), your diff's context lines MUST come from within that window. Do not reference lines outside the shown window as context lines.\n\n" +
        "After the diff, provide a brief reasoning section explaining what you changed and why.\n\n" +
        "Format your response EXACTLY as:\n" +
        "~~~diff\n<unified diff here>\n~~~\n\n## Reasoning\n<your reasoning here>";

      let userPrompt =
        `## Issue\n${issueText.slice(0, MAX_ISSUE_CHARS)}\n\n` +
        `## Analysis\n${explanation.slice(0, 1500)}\n\n` +
        `## Current Code (REAL file content — your diff must match this exactly)\n${codeBlocks.join("\n\n")}\n\n` +
        `## Task\nGenerate a unified diff to fix this issue. ` +
        `Use the EXACT file paths from the code context above for the --- and +++ headers. ` +
        `Every context and removed line must match the real file content shown above. ` +
        `Do not use placeholders or invent existing code.`;

      if (feedback) {
        userPrompt += `\n\n## User Feedback on Previous Fix\n${feedback}\n\nPlease revise the fix based on this feedback.`;
      }

      // Generate the diff, with one retry if validation fails OR the
      // response was truncated by the token limit (finish_reason "length").
      // Truncation detection matters separately from content validation:
      // a cut-off diff's existing lines can still match the real file just
      // fine, so matchRatio alone won't catch it — this is what let a
      // truncated diff reach the user for approval before (only caught
      // later, downstream, by the structural check at apply time).
      let { content: fixResponse, finishReason } = await callLLMWithMeta(systemPrompt, userPrompt, groqKey, FIX_MODEL, 6000);
      let diff = "";
      let reasoning = "";
      const diffMatch = fixResponse.match(DIFF_BLOCK_RE);
      diff = diffMatch ? diffMatch[1].trim() : fixResponse.trim();
      const reasoningMatch = fixResponse.match(REASONING_RE);
      reasoning = reasoningMatch ? reasoningMatch[1].trim() : "";
      if (finishReason === "length") {
        console.log(`[propose_fix] first attempt was truncated by token limit (finish_reason=length)`);
      }

      // Correct file paths in the diff headers to match real paths
      const { oldPath } = extractDiffPaths(diff);
      if (oldPath && filePaths.length > 0) {
        const realPath = filePaths.find((p) => oldPath.endsWith(p) || p.endsWith(oldPath)) || filePaths[0];
        if (oldPath !== realPath) {
          console.log(`[propose_fix] correcting diff path from '${oldPath}' to '${realPath}'`);
          diff = correctDiffPaths(diff, realPath);
        }
      }

      // Validate the diff against real file content
      let validationResults: { valid: boolean; matchRatio: number; unmatchedSample: string[] } = { valid: true, matchRatio: 1, unmatchedSample: [] };
      if (filePaths.length === 1 && fileContents.has(filePaths[0])) {
        validationResults = validateDiffAgainstFile(diff, fileContents.get(filePaths[0])!);
        console.log(`[propose_fix] diff validation: matchRatio=${validationResults.matchRatio.toFixed(2)} valid=${validationResults.valid} unmatchedSample=${JSON.stringify(validationResults.unmatchedSample)}`);
      } else if (filePaths.length > 0) {
        const firstFile = filePaths[0];
        if (fileContents.has(firstFile)) {
          validationResults = validateDiffAgainstFile(diff, fileContents.get(firstFile)!);
          console.log(`[propose_fix] diff validation (first file '${firstFile}'): matchRatio=${validationResults.matchRatio.toFixed(2)} valid=${validationResults.valid}`);
        }
      }

      // Also check whether the diff would actually APPLY cleanly — this is
      // a stricter, different check than validateDiffAgainstFile above,
      // which only confirms each line exists somewhere in the file, not
      // that the hunk's lines are in the correct sequence relative to each
      // other. A diff can pass the line-existence check and still fail to
      // apply. Running the same check github-action uses at commit time
      // here means that failure is caught before the user ever approves
      // the diff, instead of several steps later at Fork & Push.
      let applyError: string | null = checkDiffApplies(diff, fileContents);
      if (applyError) console.log(`[propose_fix] diff would NOT apply cleanly: ${applyError}`);

      // Retry once if validation failed, the diff wouldn't actually apply,
      // or the response was truncated
      if (!validationResults.valid || applyError || finishReason === "length") {
        const retryReason = finishReason === "length"
          ? "the response was truncated by the token limit"
          : applyError
          ? `the diff would not actually apply cleanly (${applyError})`
          : `it failed content validation (matchRatio=${validationResults.matchRatio.toFixed(2)})`;
        console.log(`[propose_fix] first attempt needs retry: ${retryReason}`);
        const retryNote = finishReason === "length"
          ? `\n\n## IMPORTANT: Your previous response was cut off before it finished (you ran out of output length).\n` +
            `Please regenerate the diff more concisely — use minimal context lines per hunk (2-3 lines is enough), and do not restate large unchanged blocks. Make sure your diff and reasoning are fully complete this time, ending with a properly closed code fence.`
          : applyError
          ? `\n\n## IMPORTANT: Your previous diff attempt does not apply cleanly to the real file: ${applyError}\n` +
            `This means the sequence of lines in your hunk does not match how those lines actually appear in the real file above, even though the individual lines may be real. ` +
            `Please regenerate the diff, copying each hunk's context and removed lines EXACTLY as they appear, in the EXACT order they appear, directly from the real file content shown above — do not reorder, skip, or reconstruct lines from memory.`
          : `\n\n## IMPORTANT: Your previous diff attempt did NOT match the real file content.\n` +
            `The following lines in your diff did not exist in the real file:\n` +
            validationResults.unmatchedSample.map((l) => `  - "${l.slice(0, 100)}"`).join("\n") + "\n\n" +
            `Please regenerate the diff. Ensure every context line (space prefix) and removed line (- prefix) is copied EXACTLY from the real file content above. Do not paraphrase or invent existing code.`;
        const retryResult = await callLLMWithMeta(systemPrompt, userPrompt + retryNote, groqKey, FIX_MODEL, 6000);
        fixResponse = retryResult.content;
        finishReason = retryResult.finishReason;
        if (finishReason === "length") {
          console.log(`[propose_fix] retry was ALSO truncated by token limit`);
        }
        const retryDiffMatch = fixResponse.match(DIFF_BLOCK_RE);
        diff = retryDiffMatch ? retryDiffMatch[1].trim() : fixResponse.trim();
        const retryReasoningMatch = fixResponse.match(REASONING_RE);
        reasoning = retryReasoningMatch ? retryReasoningMatch[1].trim() : "";

        const { oldPath: retryOldPath } = extractDiffPaths(diff);
        if (retryOldPath && filePaths.length > 0) {
          const realPath = filePaths.find((p) => retryOldPath.endsWith(p) || p.endsWith(retryOldPath)) || filePaths[0];
          if (retryOldPath !== realPath) {
            console.log(`[propose_fix] correcting retry diff path from '${retryOldPath}' to '${realPath}'`);
            diff = correctDiffPaths(diff, realPath);
          }
        }

        if (filePaths.length >= 1 && fileContents.has(filePaths[0])) {
          validationResults = validateDiffAgainstFile(diff, fileContents.get(filePaths[0])!);
          console.log(`[propose_fix] retry diff validation: matchRatio=${validationResults.matchRatio.toFixed(2)} valid=${validationResults.valid}`);
        }
        applyError = checkDiffApplies(diff, fileContents);
        if (applyError) console.log(`[propose_fix] retry diff STILL would not apply cleanly: ${applyError}`);
      }

      // If still truncated after the retry, surface a clear, specific error
      // — this is a different problem than hallucination (matchRatio can
      // look fine right up to the cutoff point), so it gets its own message.
      if (finishReason === "length") {
        const msg = `Unable to generate a complete diff — the response was cut off by the token limit twice in a row. The file or change may be too large for automatic generation. Try describing a narrower, more specific change, or splitting this into smaller issues.`;
        console.error(`[propose_fix] ${msg}`);
        return new Response(JSON.stringify({ error: msg, diff: null, reasoning }), {
          status: 422,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // If still invalid after retry, surface a clear error
      if (!validationResults.valid) {
        const msg = `Unable to generate a diff that matches the actual file content (match ratio: ${(validationResults.matchRatio * 100).toFixed(0)}%). The model may be hallucinating file structure. Please try rephrasing the issue or providing more specific details about which file and function to modify.`;
        console.error(`[propose_fix] ${msg}`);
        return new Response(JSON.stringify({ error: msg, diff: null, reasoning }), {
          status: 422,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // If the diff still won't actually apply after the retry, don't let
      // it reach the user for approval — this is exactly the gap that let
      // an unapplicable diff get approved and only fail several steps
      // later at Fork & Push.
      if (applyError) {
        const msg = `Unable to generate a diff that applies cleanly to the real file (${applyError}). The model produced lines that individually exist in the file but not in the right sequence. Please try rephrasing the issue, or narrowing it to a smaller, more specific change.`;
        console.error(`[propose_fix] ${msg}`);
        return new Response(JSON.stringify({ error: msg, diff: null, reasoning }), {
          status: 422,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      await supabase
        .from("issue_solver_sessions")
        .update({
          proposed_diff: diff,
          diff_reasoning: reasoning,
          fix_approved: false,
          updated_at: new Date().toISOString(),
        })
        .eq("id", sessionId);

      return new Response(JSON.stringify({ diff, reasoning }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── Action: approve_fix (Stage 4 gate) ────────────────────────────────
    if (action === "approve_fix") {
      if (!sessionId) {
        return new Response(JSON.stringify({ error: "session_id is required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      await supabase
        .from("issue_solver_sessions")
        .update({ fix_approved: true, stage: "fork", updated_at: new Date().toISOString() })
        .eq("id", sessionId);

      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── Action: get_session ──────────────────────────────────────────────
    if (action === "get_session") {
      if (!sessionId) {
        return new Response(JSON.stringify({ error: "session_id is required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: session, error: sessionErr } = await supabase
        .from("issue_solver_sessions")
        .select("*")
        .eq("id", sessionId)
        .maybeSingle();

      if (sessionErr || !session) {
        return new Response(JSON.stringify({ error: "Session not found" }), {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ session }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: "Unknown action" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
