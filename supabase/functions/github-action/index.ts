import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const GITHUB_API = "https://api.github.com";

function parseGithubUrl(raw: string): { owner: string; repo: string } {
  const u = new URL(raw.trim());
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts.length < 2) throw new Error("Invalid GitHub URL");
  return { owner: parts[0], repo: parts[1].replace(/\.git$/, "") };
}

// Parse a unified diff into per-file changes.
// Returns an array of { filepath, originalContent, newContent } by applying hunks.
interface FileChange {
  filepath: string;
  newContent: string;
}

function parseUnifiedDiff(diff: string): FileChange[] {
  const lines = diff.split("\n");
  const changes: FileChange[] = [];
  let i = 0;

  while (i < lines.length) {
    // Find next --- /+++ pair
    let minusIdx = -1;
    for (let j = i; j < lines.length; j++) {
      if (lines[j].startsWith("--- ")) {
        minusIdx = j;
        break;
      }
    }
    if (minusIdx === -1) break;

    const plusIdx = minusIdx + 1;
    if (plusIdx >= lines.length || !lines[plusIdx].startsWith("+++ ")) {
      i = minusIdx + 1;
      continue;
    }

    // Extract filepath from +++ line (strip "b/" prefix if present)
    let filepath = lines[plusIdx].slice(4).trim();
    if (filepath.startsWith("b/")) filepath = filepath.slice(2);

    // Collect hunk lines
    i = plusIdx + 1;
    const newLines: string[] = [];

    while (i < lines.length) {
      const line = lines[i];
      if (line.startsWith("--- ") || line.startsWith("diff ")) break;
      if (line.startsWith("@@")) {
        i++;
        continue;
      }
      if (line.startsWith(" ") || line.startsWith("+")) {
        // Context line or added line → part of new content
        newLines.push(line.startsWith("+") ? line.slice(1) : line.slice(1));
      }
      // Lines starting with "-" are removed → skip
      // Lines starting with "\" are diff metadata → skip
      i++;
    }

    changes.push({ filepath, newContent: newLines.join("\n") });
  }

  return changes;
}

async function githubFetch(path: string, token: string, options: RequestInit = {}): Promise<Response> {
  return fetch(`${GITHUB_API}${path}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "codemap",
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const action: string | undefined = body.action;

    const githubToken: string | undefined = body.github_token;
    if (!githubToken) {
      return new Response(JSON.stringify({ error: "github_token is required for GitHub operations" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // ─── Action: get_user ─────────────────────────────────────────────────
    if (action === "get_user") {
      const res = await githubFetch("/user", githubToken);
      if (!res.ok) {
        const detail = await res.text();
        return new Response(JSON.stringify({ error: `GitHub auth failed (${res.status}): ${detail.slice(0, 200)}` }), {
          status: res.status,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const user = await res.json();
      return new Response(JSON.stringify({ login: user.login, id: user.id, name: user.name || user.login }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── Action: apply_to_fork (Stage 5a) ─────────────────────────────────
    if (action === "apply_to_fork") {
      const sessionId: string | undefined = body.session_id;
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

      if (!session.fix_approved) {
        return new Response(JSON.stringify({ error: "Fix must be approved before applying to fork" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      if (!session.proposed_diff) {
        return new Response(JSON.stringify({ error: "No proposed diff to apply" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { owner, repo } = parseGithubUrl(session.github_url);

      // 1. Get the authenticated user's login
      const userRes = await githubFetch("/user", githubToken);
      if (!userRes.ok) {
        const detail = await userRes.text();
        return new Response(JSON.stringify({ error: `GitHub auth failed (${userRes.status}): ${detail.slice(0, 200)}` }), {
          status: 402,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const user = await userRes.json();
      const ghUser: string = user.login;

      // 2. Check if fork already exists, fork if not.
      // Special case: if the authenticated user IS the repo owner, there's
      // nothing to fork — GitHub doesn't allow forking your own repo to
      // yourself, and you already have push access. Work directly on the
      // origin repo instead.
      let forkFullName: string;

      if (ghUser.toLowerCase() === owner.toLowerCase()) {
        forkFullName = `${owner}/${repo}`;
      } else {
      const forkCheckRes = await githubFetch(`/repos/${ghUser}/${repo}`, githubToken);

      if (forkCheckRes.status === 404) {
        // Fork the repo
        const forkRes = await githubFetch(`/repos/${owner}/${repo}/forks`, githubToken, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ default_branch_only: true }),
        });
        if (!forkRes.ok) {
          const detail = await forkRes.text();
          return new Response(JSON.stringify({ error: `Failed to fork repo (${forkRes.status}): ${detail.slice(0, 200)}` }), {
            status: 502,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        const forkData = await forkRes.json();
        forkFullName = forkData.full_name;

        // Wait for fork to be ready (poll for up to 30 seconds)
        let ready = false;
        for (let attempt = 0; attempt < 15; attempt++) {
          await new Promise((r) => setTimeout(r, 2000));
          const checkRes = await githubFetch(`/repos/${forkFullName}`, githubToken);
          if (checkRes.ok) {
            const checkData = await checkRes.json();
            // Fork is ready when it has a default branch
            if (checkData.default_branch) {
              ready = true;
              break;
            }
          }
        }
        if (!ready) {
          return new Response(JSON.stringify({ error: "Fork creation timed out — please retry in a moment" }), {
            status: 504,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      } else if (forkCheckRes.ok) {
        const forkData = await forkCheckRes.json();
        // Check if it's actually a fork of the upstream repo
        if (forkData.parent && forkData.parent.full_name === `${owner}/${repo}`) {
          forkFullName = forkData.full_name;
        } else {
          // User has a repo with the same name but it's not a fork of the upstream
          return new Response(JSON.stringify({ error: `You already have a repo named ${repo} that is not a fork of ${owner}/${repo}. Please rename or delete it first.` }), {
            status: 409,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      } else {
        const detail = await forkCheckRes.text();
        return new Response(JSON.stringify({ error: `Failed to check fork status (${forkCheckRes.status}): ${detail.slice(0, 200)}` }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      } // end else (ghUser !== owner)

      // 3. Get the default branch's latest commit SHA
      const branchRes = await githubFetch(`/repos/${forkFullName}`, githubToken);
      if (!branchRes.ok) {
        const detail = await branchRes.text();
        return new Response(JSON.stringify({ error: `Failed to get fork info (${branchRes.status}): ${detail.slice(0, 200)}` }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const forkInfo = await branchRes.json();
      const defaultBranch: string = forkInfo.default_branch;

      const refRes = await githubFetch(`/repos/${forkFullName}/git/refs/heads/${defaultBranch}`, githubToken);
      if (!refRes.ok) {
        const detail = await refRes.text();
        return new Response(JSON.stringify({ error: `Failed to get branch ref (${refRes.status}): ${detail.slice(0, 200)}` }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const refData = await refRes.json();
      const baseSha: string = refData.object.sha;

      // 4. Create a new branch
      const branchName = `codemap-fix-${Date.now().toString(36)}`;
      const createBranchRes = await githubFetch(`/repos/${forkFullName}/git/refs`, githubToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ref: `refs/heads/${branchName}`,
          sha: baseSha,
        }),
      });
      if (!createBranchRes.ok) {
        const detail = await createBranchRes.text();
        return new Response(JSON.stringify({ error: `Failed to create branch (${createBranchRes.status}): ${detail.slice(0, 200)}` }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // 5. Parse the diff and commit each file change
      const fileChanges = parseUnifiedDiff(session.proposed_diff);

      if (fileChanges.length === 0) {
        return new Response(JSON.stringify({ error: "Could not parse any file changes from the proposed diff" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const commitShas: string[] = [];
      for (const change of fileChanges) {
        // Get the current file content (to get its blob SHA for update)
        const fileRes = await githubFetch(`/repos/${forkFullName}/contents/${change.filepath}?ref=${branchName}`, githubToken);
        let fileSha: string | null = null;
        if (fileRes.ok) {
          const fileData = await fileRes.json();
          fileSha = fileData.sha;
        }

        // Create or update the file
        const content = btoa(unescape(encodeURIComponent(change.newContent)));
        const upsertRes = await githubFetch(`/repos/${forkFullName}/contents/${change.filepath}`, githubToken, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `fix: apply CodeMap patch for ${change.filepath}`,
            content,
            branch: branchName,
            ...(fileSha ? { sha: fileSha } : {}),
          }),
        });

        if (!upsertRes.ok) {
          const detail = await upsertRes.text();
          return new Response(JSON.stringify({ error: `Failed to update ${change.filepath} (${upsertRes.status}): ${detail.slice(0, 200)}` }), {
            status: 502,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const upsertData = await upsertRes.json();
        if (upsertData.commit?.sha) commitShas.push(upsertData.commit.sha);
      }

      const lastCommitSha = commitShas[commitShas.length - 1] || baseSha;
      const branchUrl = `https://github.com/${forkFullName}/tree/${branchName}`;

      // Update session
      await supabase
        .from("issue_solver_sessions")
        .update({
          branch_name: branchName,
          branch_url: branchUrl,
          commit_sha: lastCommitSha,
          stage: "pr",
          updated_at: new Date().toISOString(),
        })
        .eq("id", sessionId);

      return new Response(JSON.stringify({
        branch_name: branchName,
        branch_url: branchUrl,
        commit_sha: lastCommitSha,
        fork_full_name: forkFullName,
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── Action: open_pr (Stage 5b) ───────────────────────────────────────
    if (action === "open_pr") {
      const sessionId: string | undefined = body.session_id;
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

      if (!session.branch_name) {
        return new Response(JSON.stringify({ error: "Must apply fix to fork (Stage 5a) before opening a PR" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { owner, repo } = parseGithubUrl(session.github_url);

      // Get user login for fork owner
      const userRes = await githubFetch("/user", githubToken);
      if (!userRes.ok) {
        const detail = await userRes.text();
        return new Response(JSON.stringify({ error: `GitHub auth failed (${userRes.status}): ${detail.slice(0, 200)}` }), {
          status: 402,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const user = await userRes.json();
      const ghUser: string = user.login;

      // Generate PR title and body using Groq
      const groqKey = Deno.env.get("GROQ_API_KEY");
      let prTitle = `fix: ${session.branch_name}`;
      let prBody = "";

      if (groqKey) {
        const systemPrompt =
          "You generate a pull request title and body for a code fix. " +
          "The title should be concise (max 72 chars) and follow conventional commits format. " +
          "The body should summarize: what was changed, why, and reference the original issue. " +
          "Format your response EXACTLY as:\n" +
          "TITLE: <pr title>\n" +
          "BODY: <pr body as markdown>";

        const issueRef = session.issue_number ? `Closes #${session.issue_number}` : "";
        const userPrompt =
          `## Issue\n${session.issue_text}\n\n` +
          `## Fix Reasoning\n${session.diff_reasoning || ""}\n\n` +
          `## Diff\n${session.proposed_diff || ""}\n\n` +
          `## Task\nGenerate a PR title and body. ${issueRef ? `Include "${issueRef}" in the body.` : ""}`;

        const prResponse = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${groqKey}`,
          },
          body: JSON.stringify({
            model: Deno.env.get("ISSUE_SOLVER_FIX_MODEL") || "openai/gpt-oss-120b",
            max_completion_tokens: 1024,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          }),
        });

        if (prResponse.ok) {
          const prData = await prResponse.json();
          const content = prData.choices?.[0]?.message?.content || "";
          const titleMatch = content.match(/TITLE:\s*(.+)/);
          const bodyMatch = content.match(/BODY:\s*([\s\S]*?)$/);
          if (titleMatch) prTitle = titleMatch[1].trim();
          if (bodyMatch) prBody = bodyMatch[1].trim();
        }
      }

      if (!prBody) {
        prBody = `## Fix\n\n${session.diff_reasoning || "Automated fix generated by CodeMap."}\n\n${session.issue_number ? `Closes #${session.issue_number}` : ""}`;
      }

      // Open the PR against the upstream repo
      const head = `${ghUser}:${session.branch_name}`;
      const prRes = await githubFetch(`/repos/${owner}/${repo}/pulls`, githubToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: prTitle,
          body: prBody,
          head,
          base: "main",
        }),
      });

      if (!prRes.ok) {
        const detail = await prRes.text();
        // If base "main" fails, try "master"
        if (detail.includes("No commits between")) {
          const prRes2 = await githubFetch(`/repos/${owner}/${repo}/pulls`, githubToken, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: prTitle,
              body: prBody,
              head,
              base: "master",
            }),
          });
          if (!prRes2.ok) {
            const detail2 = await prRes2.text();
            return new Response(JSON.stringify({ error: `Failed to open PR (${prRes2.status}): ${detail2.slice(0, 200)}` }), {
              status: 502,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }
          const prData = await prRes2.json();
          await supabase
            .from("issue_solver_sessions")
            .update({
              pr_url: prData.html_url,
              pr_number: prData.number,
              fork_approved: true,
              stage: "done",
              updated_at: new Date().toISOString(),
            })
            .eq("id", sessionId);

          return new Response(JSON.stringify({ pr_url: prData.html_url, pr_number: prData.number }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ error: `Failed to open PR (${prRes.status}): ${detail.slice(0, 200)}` }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const prData = await prRes.json();

      await supabase
        .from("issue_solver_sessions")
        .update({
          pr_url: prData.html_url,
          pr_number: prData.number,
          fork_approved: true,
          stage: "done",
          updated_at: new Date().toISOString(),
        })
        .eq("id", sessionId);

      return new Response(JSON.stringify({ pr_url: prData.html_url, pr_number: prData.number }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── Action: get_pr_details ───────────────────────────────────────────
    if (action === "get_pr_details") {
      const sessionId: string | undefined = body.session_id;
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

      if (sessionErr || !session || !session.pr_number) {
        return new Response(JSON.stringify({ error: "Session or PR number not found" }), {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { owner, repo } = parseGithubUrl(session.github_url);
      const prNumber = session.pr_number;

      // Fetch PR data
      const prRes = await githubFetch(`/repos/${owner}/${repo}/pulls/${prNumber}`, githubToken);
      let prInfo = null;
      if (prRes.ok) {
        const p = await prRes.json();
        prInfo = {
          state: p.state, // 'open', 'closed'
          merged: p.merged,
          mergeable_state: p.mergeable_state, // 'clean', 'dirty', 'blocked', etc.
          title: p.title,
          html_url: p.html_url,
          head_branch: p.head?.ref,
          created_at: p.created_at,
          updated_at: p.updated_at,
        };
      }

      // Fetch PR Issue Comments
      const issueCommentsRes = await githubFetch(`/repos/${owner}/${repo}/issues/${prNumber}/comments`, githubToken);
      let comments: { id: number; user: string; body: string; created_at: string; type: string }[] = [];
      if (issueCommentsRes.ok) {
        const ic = await issueCommentsRes.json();
        comments.push(...(ic || []).map((c: any) => ({
          id: c.id,
          user: c.user?.login || "anonymous",
          body: c.body,
          created_at: c.created_at,
          type: "issue_comment",
        })));
      }

      // Fetch PR Review Comments
      const reviewCommentsRes = await githubFetch(`/repos/${owner}/${repo}/pulls/${prNumber}/comments`, githubToken);
      if (reviewCommentsRes.ok) {
        const rc = await reviewCommentsRes.json();
        comments.push(...(rc || []).map((c: any) => ({
          id: c.id,
          user: c.user?.login || "anonymous",
          body: c.path ? `[${c.path} L${c.line || c.original_line || ''}] ${c.body}` : c.body,
          created_at: c.created_at,
          type: "review_comment",
        })));
      }

      comments.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

      // Fetch Checks / CI status
      let checksStatus = { status: "unknown", total: 0, passed: 0, failed: 0 };
      if (session.commit_sha) {
        const checksRes = await githubFetch(`/repos/${owner}/${repo}/commits/${session.commit_sha}/check-runs`, githubToken);
        if (checksRes.ok) {
          const cr = await checksRes.json();
          const runs = cr.check_runs || [];
          const passed = runs.filter((r: any) => r.conclusion === "success").length;
          const failed = runs.filter((r: any) => r.conclusion === "failure").length;
          let overall = "pending";
          if (runs.length > 0) {
            if (failed > 0) overall = "failed";
            else if (passed === runs.length) overall = "passed";
          }
          checksStatus = { status: overall, total: runs.length, passed, failed };
        }
      }

      return new Response(JSON.stringify({ prInfo, comments, checksStatus }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── Action: push_revision ───────────────────────────────────────────
    if (action === "push_revision") {
      const sessionId: string | undefined = body.session_id;
      const customDiff: string | undefined = body.diff;
      const commitMessage: string | undefined = body.commit_message;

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

      if (sessionErr || !session || !session.branch_name) {
        return new Response(JSON.stringify({ error: "Session or branch not found" }), {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const diffToApply = customDiff || session.proposed_diff;
      if (!diffToApply) {
        return new Response(JSON.stringify({ error: "No diff to push" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { repo } = parseGithubUrl(session.github_url);

      const userRes = await githubFetch("/user", githubToken);
      if (!userRes.ok) {
        return new Response(JSON.stringify({ error: "GitHub auth failed" }), {
          status: userRes.status,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const user = await userRes.json();
      const ghUser: string = user.login;
      const forkFullName = `${ghUser}/${repo}`;

      const fileChanges = parseUnifiedDiff(diffToApply);
      if (fileChanges.length === 0) {
        return new Response(JSON.stringify({ error: "Could not parse diff changes" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const branchName = session.branch_name;
      let lastCommitSha = "";

      for (const change of fileChanges) {
        const fileRes = await githubFetch(`/repos/${forkFullName}/contents/${change.filepath}?ref=${branchName}`, githubToken);
        let fileSha: string | null = null;
        if (fileRes.ok) {
          const fileData = await fileRes.json();
          fileSha = fileData.sha;
        }

        const content = btoa(unescape(encodeURIComponent(change.newContent)));
        const upsertRes = await githubFetch(`/repos/${forkFullName}/contents/${change.filepath}`, githubToken, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: commitMessage || `fix: update CodeMap revision for ${change.filepath}`,
            content,
            branch: branchName,
            ...(fileSha ? { sha: fileSha } : {}),
          }),
        });

        if (!upsertRes.ok) {
          const detail = await upsertRes.text();
          return new Response(JSON.stringify({ error: `Failed to push update (${upsertRes.status}): ${detail.slice(0, 200)}` }), {
            status: 502,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        const upsertData = await upsertRes.json();
        if (upsertData.commit?.sha) lastCommitSha = upsertData.commit.sha;
      }

      if (lastCommitSha) {
        await supabase
          .from("issue_solver_sessions")
          .update({ commit_sha: lastCommitSha, updated_at: new Date().toISOString() })
          .eq("id", sessionId);
      }

      return new Response(JSON.stringify({ success: true, commit_sha: lastCommitSha }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ─── Action: post_pr_comment ─────────────────────────────────────────
    if (action === "post_pr_comment") {
      const sessionId: string | undefined = body.session_id;
      const commentBody: string | undefined = body.comment_body;

      if (!sessionId || !commentBody) {
        return new Response(JSON.stringify({ error: "session_id and comment_body are required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: session } = await supabase
        .from("issue_solver_sessions")
        .select("github_url, pr_number")
        .eq("id", sessionId)
        .maybeSingle();

      if (!session || !session.pr_number) {
        return new Response(JSON.stringify({ error: "Session or PR number not found" }), {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { owner, repo } = parseGithubUrl(session.github_url);
      const prRes = await githubFetch(`/repos/${owner}/${repo}/issues/${session.pr_number}/comments`, githubToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: commentBody }),
      });

      if (!prRes.ok) {
        const detail = await prRes.text();
        return new Response(JSON.stringify({ error: `Failed to post comment (${prRes.status}): ${detail.slice(0, 200)}` }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const data = await prRes.json();
      return new Response(JSON.stringify({ comment_url: data.html_url }), {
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
