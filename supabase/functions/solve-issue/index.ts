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
const MAX_TOTAL_CODE_CHARS = 4000;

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
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`LLM API failed (${res.status}): ${detail.slice(0, 300)}`);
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
      const maxScore = Math.max(...fileRows.map((f) => f.centrality_score), 0.0001);

      // Build graph context for the implicated files
      const implicatedFileIds = new Set(chunks.map((c) => c.file_id || c.id));
      const graphContextParts: string[] = [];
      for (const chunk of chunks) {
        const fileId = chunk.file_id || chunk.id;
        const file = fileMap.get(fileId);
        if (!file) continue;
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

      // Re-retrieve the code chunks for the implicated files to give the fix model full file content
      const implicatedFiles = (session.analysis as { implicated_files?: { filepath: string }[] }).implicated_files || [];
      const filePaths = implicatedFiles.map((f) => f.filepath);

      // Fetch full file contents from chunks (file-level chunks have the full code)
      const { data: fileChunks } = await supabase
        .from("chunks")
        .select("filepath, name, start_line, end_line, code, chunk_type")
        .eq("repo_id", session.repo_id)
        .in("filepath", filePaths)
        .order("filepath", { ascending: true })
        .order("start_line", { ascending: true });

      // Also fetch the issue text and analysis explanation
      const issueText = session.issue_text;
      const analysisData = session.analysis as { explanation?: string };
      const explanation = analysisData.explanation || "";

      // Build the full code context (truncated to stay under TPM limits)
      const codeBlocks: string[] = [];
      const seenFiles = new Set<string>();
      let totalCodeChars = 0;
      for (const chunk of (fileChunks || []) as { filepath: string; name: string | null; start_line: number; end_line: number; code: string; chunk_type: string }[]) {
        if (totalCodeChars >= MAX_TOTAL_CODE_CHARS) break;
        const remaining = MAX_TOTAL_CODE_CHARS - totalCodeChars;
        const trimmedCode = chunk.code.slice(0, Math.min(MAX_CODE_BLOCK_CHARS, remaining));
        if (chunk.chunk_type === "file" && !seenFiles.has(chunk.filepath)) {
          seenFiles.add(chunk.filepath);
          codeBlocks.push(`--- ${chunk.filepath} (full file) ---\n${trimmedCode}`);
        } else if (!seenFiles.has(chunk.filepath)) {
          codeBlocks.push(`--- ${chunk.filepath} [lines ${chunk.start_line}-${chunk.end_line}] (${chunk.chunk_type}: ${chunk.name || "anonymous"}) ---\n${trimmedCode}`);
        }
        totalCodeChars += trimmedCode.length;
      }

      const systemPrompt =
        "You are CodeMap's fix generator. You produce a concrete patch to fix a reported issue. " +
        "Output a unified diff (git diff format) that can be applied to the affected file(s). " +
        "The diff must be syntactically valid and minimal — change only what's needed to fix the issue. " +
        "After the diff, provide a brief reasoning section explaining what you changed and why.\n\n" +
        "Format your response EXACTLY as:\n" +
        "```diff\n<unified diff here>\n```\n\n## Reasoning\n<your reasoning here>";

      let userPrompt =
        `## Issue\n${issueText.slice(0, MAX_ISSUE_CHARS)}\n\n` +
        `## Analysis\n${explanation.slice(0, 1500)}\n\n` +
        `## Current Code\n${codeBlocks.join("\n\n")}\n\n` +
        `## Task\nGenerate a unified diff to fix this issue. The diff must use proper --- /+++ headers with real file paths and @@ hunk headers.`;

      if (feedback) {
        userPrompt += `\n\n## User Feedback on Previous Fix\n${feedback}\n\nPlease revise the fix based on this feedback.`;
      }

      const fixResponse = await callLLM(systemPrompt, userPrompt, groqKey, FIX_MODEL, 4096);

      // Parse out the diff and reasoning
      let diff = "";
      let reasoning = "";
      const diffMatch = fixResponse.match(/```diff\n([\s\S]*?)```/);
      if (diffMatch) {
        diff = diffMatch[1].trim();
      } else {
        // Fallback: if no diff block, treat the whole response as diff
        diff = fixResponse.trim();
      }
      const reasoningMatch = fixResponse.match(/##\s*Reasoning\s*\n([\s\S]*?)$/);
      if (reasoningMatch) {
        reasoning = reasoningMatch[1].trim();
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
