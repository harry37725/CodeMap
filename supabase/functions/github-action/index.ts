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

interface Hunk {
  oldStart: number | null; // 1-based line number in the original file, or
  // null if the model omitted it (this model has repeatedly produced bare
  // "@@" headers with no line numbers at all — content-based matching
  // below is the primary mechanism precisely because line numbers can't be
  // relied on).
  lines: { marker: " " | "+" | "-"; text: string }[];
}

interface FileDiffSection {
  filepath: string;
  hunks: Hunk[];
}

function isStructurallyValidContent(content: string): { valid: boolean; reason: string } {
  if (content.trim().length === 0) return { valid: false, reason: "empty content" };

  // Check balanced brackets
  let braces = 0, parens = 0, brackets = 0;
  let inString: string | null = null;
  let inTemplate = false;
  let escaped = false;
  for (let k = 0; k < content.length; k++) {
    const ch = content[k];
    if (escaped) { escaped = false; continue; }
    if (ch === "\\" && inString) { escaped = true; continue; }
    if (inString) {
      if (ch === inString) inString = null;
      continue;
    }
    if (ch === "'" || ch === '"') { inString = ch; continue; }
    if (ch === "`" && !inTemplate) { inTemplate = true; continue; }
    if (ch === "`" && inTemplate) { inTemplate = false; continue; }
    if (inTemplate) continue;
    if (ch === "{") braces++;
    else if (ch === "}") braces--;
    else if (ch === "(") parens++;
    else if (ch === ")") parens--;
    else if (ch === "[") brackets++;
    else if (ch === "]") brackets--;
  }
  if (braces !== 0 || parens !== 0 || brackets !== 0) {
    return { valid: false, reason: `unbalanced brackets ({:${braces}, (:${parens}, [:${brackets})` };
  }

  // Check for dangling/incomplete JSX tags at end of file
  const trimmed = content.trimEnd();
  const last300 = trimmed.slice(-300);
  // Look for an unclosed < (not followed by a matching > before EOF)
  const lastOpenTag = last300.lastIndexOf("<");
  if (lastOpenTag !== -1) {
    const afterOpen = last300.slice(lastOpenTag);
    if (!afterOpen.includes(">")) {
      return { valid: false, reason: "content ends with an incomplete JSX tag (unclosed '<')" };
    }
  }

  return { valid: true, reason: "" };
}

// Parse a unified diff into per-file sections, each with its individual
// hunks kept separate (never flattened together). Each hunk retains its
// claimed starting line number from the "@@ -oldStart,oldLines +newStart,newLines @@"
// header, which applyHunksToContent uses to locate and verify the hunk
// against the real original file content.
function parseDiffSections(diff: string): FileDiffSection[] {
  const lines = diff.split("\n");
  const sections: FileDiffSection[] = [];
  let i = 0;

  while (i < lines.length) {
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

    let filepath = lines[plusIdx].slice(4).trim();
    if (filepath.startsWith("b/")) filepath = filepath.slice(2);

    i = plusIdx + 1;
    const hunks: Hunk[] = [];
    let currentHunk: Hunk | null = null;

    while (i < lines.length) {
      const line = lines[i];
      if (line.startsWith("--- ") || line.startsWith("diff ")) break;

      // Accept a bare "@@" with no line numbers at all — this model has
      // repeatedly produced hunk headers with the range info omitted. Any
      // line starting with "@@" begins a new hunk; the number, if present,
      // is used as a hint but is never required.
      const hunkHeaderMatch = line.match(/^@@(?:\s*-(\d+))?/);
      if (hunkHeaderMatch) {
        if (currentHunk) hunks.push(currentHunk);
        const num = hunkHeaderMatch[1] ? parseInt(hunkHeaderMatch[1], 10) : null;
        currentHunk = { oldStart: num, lines: [] };
        i++;
        continue;
      }

      if (currentHunk) {
        if (line.startsWith(" ")) currentHunk.lines.push({ marker: " ", text: line.slice(1) });
        else if (line.startsWith("+")) currentHunk.lines.push({ marker: "+", text: line.slice(1) });
        else if (line.startsWith("-")) currentHunk.lines.push({ marker: "-", text: line.slice(1) });
        // lines starting with "\" (e.g. "\ No newline at end of file") are metadata — skip
      }
      i++;
    }
    if (currentHunk) hunks.push(currentHunk);

    sections.push({ filepath, hunks });
  }

  return sections;
}

// Apply a file's hunks against its REAL original content, respecting each
// hunk's boundaries and verifying context/removed lines actually match
// before splicing anything in. This replaces the previous approach, which
// ignored hunk boundaries and line numbers entirely and just concatenated
// every context/added line found anywhere in the diff — which worked by
// coincidence for a single full-file hunk, but silently glued unrelated
// hunks together (or appended an insert-only hunk to the end of an
// otherwise-unchanged reproduction of the file) for any diff with more
// than one hunk per file.
//
// Hunks are matched primarily by CONTENT, not by claimed line number —
// this model has repeatedly produced hunk headers with the line-number
// range omitted entirely (bare "@@"), so line numbers are treated as an
// optional hint (used to narrow the search window when present) rather
// than a requirement. Hunks are processed in the order they appear in the
// diff (not sorted by number, since numbers may not exist), and the search
// cursor only ever moves forward through the file, which keeps multi-hunk
// diffs correctly ordered regardless of whether line numbers were given.
// Describes exactly where two strings diverge, for error messages. Simply
// truncating both to the first N characters (the previous approach) can
// show two IDENTICAL-looking previews when the real difference occurs past
// the truncation point — which is exactly what happened with a long single-
// line JSX tag, making a genuine mismatch look like a false-positive bug
// report. This finds the actual first differing character and centers the
// shown window on it, so the real discrepancy is always visible.
function describeMismatch(actual: string, expected: string): string {
  let i = 0;
  const minLen = Math.min(actual.length, expected.length);
  while (i < minLen && actual[i] === expected[i]) i++;
  const windowStart = Math.max(0, i - 30);
  const windowLen = 100;
  const actualSnip = actual.slice(windowStart, windowStart + windowLen);
  const expectedSnip = expected.slice(windowStart, windowStart + windowLen);
  const pointer = " ".repeat(Math.min(i - windowStart, windowLen)) + "^";
  return (
    `first difference at character ${i} (line lengths: file=${actual.length}, diff=${expected.length}):\n` +
    `  file:     "${actualSnip}"\n` +
    `  diff:     "${expectedSnip}"\n` +
    `            ${pointer}`
  );
}

const SEARCH_WINDOW = 15;

function applyHunksToContent(
  original: string,
  hunks: Hunk[]
): { content: string; error?: string } {
  const originalLines = original.split("\n");
  const resultLines: string[] = [];
  let origIdx = 0; // 0-based cursor into originalLines, monotonically increasing

  for (const hunk of hunks) {
    // The first non-added line in the hunk (context or removed) is what we
    // actually search for in the original file — added lines have no
    // counterpart to match against.
    const firstAnchor = hunk.lines.find((l) => l.marker !== "+");

    let matchIdx = -1;
    if (!firstAnchor) {
      // Pure-insertion hunk (only "+" lines, no context/removed at all) —
      // there's nothing to content-match against. If a line number was
      // given, use it (clamped to remain forward of our current cursor);
      // otherwise the least-wrong default is "right here" — wherever
      // previous hunks have already advanced the cursor to.
      const claimedIdx = hunk.oldStart !== null ? hunk.oldStart - 1 : origIdx;
      matchIdx = Math.max(origIdx, Math.min(claimedIdx, originalLines.length));
    } else if (hunk.oldStart !== null) {
      // Line number given — search a small window around it first (tolerates
      // minor drift, which is common even when a number IS provided).
      const claimedIdx = hunk.oldStart - 1;
      const searchStart = Math.max(origIdx, claimedIdx - SEARCH_WINDOW);
      const searchEnd = Math.min(originalLines.length, claimedIdx + SEARCH_WINDOW);
      for (let k = searchStart; k < searchEnd; k++) {
        if (originalLines[k] === firstAnchor.text) { matchIdx = k; break; }
      }
      // Fall through to a full forward scan if the windowed search missed —
      // a wildly wrong line number shouldn't fail a hunk whose content is
      // genuinely findable elsewhere in the file.
      if (matchIdx === -1) {
        for (let k = origIdx; k < originalLines.length; k++) {
          if (originalLines[k] === firstAnchor.text) { matchIdx = k; break; }
        }
      }
    } else {
      // No line number at all — scan forward from the current cursor for
      // the first line matching the hunk's anchor content.
      for (let k = origIdx; k < originalLines.length; k++) {
        if (originalLines[k] === firstAnchor.text) { matchIdx = k; break; }
      }
    }

    if (matchIdx === -1) {
      const posDesc = hunk.oldStart !== null ? `claiming to start near original line ${hunk.oldStart}` : "with no line number given";
      return {
        content: "",
        error: `could not locate hunk (${posDesc}) — expected to find "${firstAnchor?.text.slice(0, 80) ?? ""}" somewhere at or after the current position in the file, but no match was found. The diff may not match the current file content.`,
      };
    }

    // Copy unchanged lines from wherever we are up to the matched start.
    resultLines.push(...originalLines.slice(origIdx, matchIdx));
    origIdx = matchIdx;

    for (const hLine of hunk.lines) {
      if (hLine.marker === " ") {
        if (originalLines[origIdx] !== hLine.text) {
          return {
            content: "",
            error: `context line mismatch at original line ${origIdx + 1}: ${describeMismatch(originalLines[origIdx] ?? "<end of file>", hLine.text)}`,
          };
        }
        resultLines.push(hLine.text);
        origIdx++;
      } else if (hLine.marker === "-") {
        if (originalLines[origIdx] !== hLine.text) {
          return {
            content: "",
            error: `removed-line mismatch at original line ${origIdx + 1}: ${describeMismatch(originalLines[origIdx] ?? "<end of file>", hLine.text)}`,
          };
        }
        origIdx++; // consumed from original, not carried into result
      } else {
        // Added line — goes into the result, does not consume from original.
        resultLines.push(hLine.text);
      }
    }
  }

  // Copy whatever remains of the original file after the last hunk.
  resultLines.push(...originalLines.slice(origIdx));
  return { content: resultLines.join("\n") };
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

    const auth = await getAuthenticatedClient(req);
    if (auth instanceof Response) return auth;
    const { client: supabase, user } = auth;

    const githubToken: string | undefined = body.github_token;
    if (!githubToken) {
      return new Response(JSON.stringify({ error: "github_token is required for GitHub operations" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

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
        .eq("user_id", user.id)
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

      // 5. Parse the diff into per-file hunk sections (hunks kept separate,
      // never flattened — see parseDiffSections/applyHunksToContent above).
      const diffSections = parseDiffSections(session.proposed_diff);

      if (diffSections.length === 0) {
        return new Response(JSON.stringify({ error: "Could not parse any file changes from the proposed diff" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // A file section with zero parsed hunks means either the diff genuinely
      // contained no changes for that file (which shouldn't happen — it
      // wouldn't have a --- /+++ header at all in that case), or the model's
      // "@@ ... @@" hunk header didn't match the expected format and every
      // line in that hunk was silently dropped during parsing. The latter
      // previously resulted in the original file being "committed" completely
      // unchanged, with no error — exactly the "nothing happened" symptom
      // this is meant to catch. Treat it as a parse failure, not a no-op.
      for (const section of diffSections) {
        console.log(`[apply_to_fork] parsed ${section.filepath}: ${section.hunks.length} hunk(s)`);
        if (section.hunks.length === 0) {
          const msg = `Could not parse any hunks for ${section.filepath} from the proposed diff — the "@@ ... @@" hunk header may be malformed. Refusing to commit this file with no actual change applied.`;
          console.error(`[apply_to_fork] ${msg}`);
          return new Response(JSON.stringify({ error: msg }), {
            status: 422,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }

      // Phase 1: fetch each file's REAL current content and apply its hunks
      // against that real content — validating every hunk actually matches
      // before accepting it. This entire phase runs to completion (or fails)
      // BEFORE any commit is made, so a bad hunk in file 2 of 3 can't leave
      // file 1 already written with file 2/3 left broken or missing.
      const fileChanges: (FileChange & { sha: string | null })[] = [];
      for (const section of diffSections) {
        const fileRes = await githubFetch(`/repos/${forkFullName}/contents/${section.filepath}?ref=${branchName}`, githubToken);
        let fileSha: string | null = null;
        let originalContent = "";
        if (fileRes.ok) {
          const fileData = await fileRes.json();
          fileSha = fileData.sha;
          originalContent = fileData.encoding === "base64"
            ? decodeURIComponent(escape(atob(fileData.content.replace(/\n/g, ""))))
            : (fileData.content ?? "");
        } else if (fileRes.status !== 404) {
          const detail = await fileRes.text();
          return new Response(JSON.stringify({ error: `Failed to fetch current content of ${section.filepath} (${fileRes.status}): ${detail.slice(0, 200)}` }), {
            status: 502,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        // A 404 (file doesn't exist yet) is valid for a brand-new file —
        // originalContent stays "" and hunks must be pure insertions.

        const applied = applyHunksToContent(originalContent, section.hunks);
        if (applied.error) {
          const msg = `Generated patch for ${section.filepath} could not be safely applied — ${applied.error} Aborting before any files are written.`;
          console.error(`[apply_to_fork] ${msg}`);
          return new Response(JSON.stringify({ error: msg }), {
            status: 422,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Structural sanity check as a second, independent layer of defense
        // (catches truncation and similar issues the hunk-matching above
        // wouldn't necessarily flag on its own).
        const sanity = isStructurallyValidContent(applied.content);
        if (!sanity.valid) {
          const msg = `Generated patch for ${section.filepath} could not be safely applied — the resulting file content is structurally invalid (${sanity.reason}). The proposed diff was likely truncated. Aborting before any files are written.`;
          console.error(`[apply_to_fork] ${msg}`);
          return new Response(JSON.stringify({ error: msg }), {
            status: 422,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const contentChanged = applied.content !== originalContent;
        console.log(`[apply_to_fork] ${section.filepath}: ${section.hunks.length} hunk(s) applied, original=${originalContent.length} chars, new=${applied.content.length} chars, content actually changed: ${contentChanged}`);
        if (!contentChanged) {
          console.warn(`[apply_to_fork] WARNING: ${section.filepath} — applied hunks produced content IDENTICAL to the original. This file will be committed with no real change. Check whether the diff's hunks were empty, targeted the wrong file, or were no-ops.`);
        }

        fileChanges.push({ filepath: section.filepath, newContent: applied.content, sha: fileSha });
      }

      // Phase 2: all files validated successfully — now actually commit them.
      const commitShas: string[] = [];
      for (const change of fileChanges) {
        const content = btoa(unescape(encodeURIComponent(change.newContent)));
        const upsertRes = await githubFetch(`/repos/${forkFullName}/contents/${change.filepath}`, githubToken, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `fix: apply CodeMap patch for ${change.filepath}`,
            content,
            branch: branchName,
            ...(change.sha ? { sha: change.sha } : {}),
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
        .eq("id", sessionId)
        .eq("user_id", user.id);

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
        .eq("user_id", user.id)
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
            .eq("id", sessionId)
            .eq("user_id", user.id);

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
        .eq("id", sessionId)
        .eq("user_id", user.id);

      return new Response(JSON.stringify({ pr_url: prData.html_url, pr_number: prData.number }), {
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
