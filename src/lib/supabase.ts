import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

export interface Repo {
  id: string;
  github_url: string;
  status: "pending" | "processing" | "complete" | "failed";
  created_at: string;
}

export interface FileRow {
  id: string;
  repo_id: string;
  filepath: string;
  imports: string[];
  centrality_score: number;
  in_degree: number;
  out_degree: number;
}

const functionBase = `${supabaseUrl}/functions/v1`;

export async function analyzeRepo(githubUrl: string): Promise<{ repo_id: string; file_count: number; status: string }> {
  const res = await fetch(`${functionBase}/analyze-repo`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${supabaseAnonKey}`,
    },
    body: JSON.stringify({ github_url: githubUrl }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `analyze-repo failed (${res.status})`);
  return data;
}

export async function buildGraph(repoId: string): Promise<{ repo_id: string; files_ranked: number; status: string }> {
  const res = await fetch(`${functionBase}/build-graph`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${supabaseAnonKey}`,
    },
    body: JSON.stringify({ repo_id: repoId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `build-graph failed (${res.status})`);
  return data;
}

export async function fetchFiles(repoId: string): Promise<FileRow[]> {
  const { data, error } = await supabase
    .from("files")
    .select("id, repo_id, filepath, imports, centrality_score, in_degree, out_degree")
    .eq("repo_id", repoId);
  if (error) throw new Error(error.message);
  return (data || []) as FileRow[];
}

export async function fetchRepo(repoId: string): Promise<Repo | null> {
  const { data, error } = await supabase
    .from("repos")
    .select("id, github_url, status, created_at")
    .eq("id", repoId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as Repo | null;
}

export async function fetchHistory(): Promise<Repo[]> {
  const { data, error } = await supabase
    .from("repos")
    .select("id, github_url, status, created_at")
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(error.message);
  return (data || []) as Repo[];
}

export async function chunkFiles(repoId: string): Promise<{ repo_id: string; chunks_created: number }> {
  const res = await fetch(`${functionBase}/chunk-files`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${supabaseAnonKey}`,
    },
    body: JSON.stringify({ repo_id: repoId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `chunk-files failed (${res.status})`);
  return data;
}

export async function embedChunks(repoId: string): Promise<{ repo_id: string; embedded: number }> {
  const res = await fetch(`${functionBase}/embed-chunks`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${supabaseAnonKey}`,
    },
    body: JSON.stringify({ repo_id: repoId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `embed-chunks failed (${res.status})`);
  return data;
}

export interface ChatSource {
  filepath: string;
  name: string | null;
  startLine: number;
  endLine: number;
  code: string;
}

export interface ChatResponse {
  answer: string;
  sources: ChatSource[];
}

export async function askChat(repoId: string, question: string): Promise<ChatResponse> {
  const res = await fetch(`${functionBase}/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${supabaseAnonKey}`,
    },
    body: JSON.stringify({ repoId, question }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `chat failed (${res.status})`);
  return data as ChatResponse;
}

export async function generateOnboarding(repoId: string): Promise<{ repo_id: string; generated: boolean }> {
  const res = await fetch(`${functionBase}/generate-onboarding`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${supabaseAnonKey}`,
    },
    body: JSON.stringify({ repo_id: repoId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `generate-onboarding failed (${res.status})`);
  return data;
}

export async function fetchOnboardingDoc(repoId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("onboarding_docs")
    .select("content")
    .eq("repo_id", repoId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? (data.content as string) : null;
}

export interface GraphEdge {
  source: string;
  target: string;
}

export async function fetchGraphEdges(repoId: string): Promise<GraphEdge[]> {
  const { data, error } = await supabase
    .from("graph_edges")
    .select("source, target")
    .eq("repo_id", repoId);
  if (error) throw new Error(error.message);
  return (data || []) as GraphEdge[];
}

// ─── Issue Solver types & functions ──────────────────────────────────────────

export interface IssueSolverSession {
  user_id?: string | null;
  id: string;
  repo_id: string;
  github_url: string;
  issue_number: number | null;
  issue_text: string;
  stage: "ingestion" | "issue" | "locate" | "fix" | "fork" | "pr" | "done";
  analysis: {
    explanation: string;
    implicated_files: { filepath: string; name: string | null; start_line: number; end_line: number; chunk_type: string }[];
    graph_context: string[];
  } | null;
  proposed_diff: string | null;
  diff_reasoning: string | null;
  fix_approved: boolean;
  branch_name: string | null;
  branch_url: string | null;
  commit_sha: string | null;
  fork_approved: boolean;
  pr_url: string | null;
  pr_number: number | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface IssueSolverMessage {
  id: string;
  session_id: string;
  user_id: string | null;
  role: "user" | "assistant";
  content: string;
  diff_snapshot: string | null;
  stage_context: "pre_approval" | "post_pr";
  created_at: string;
}

export interface PRCommentItem {
  id: number;
  user: string;
  body: string;
  created_at: string;
  type: string;
}

export interface PRDetailsResponse {
  prInfo: {
    state: string;
    merged: boolean;
    mergeable_state: string;
    title: string;
    html_url: string;
    head_branch: string;
    created_at: string;
    updated_at: string;
  } | null;
  comments: PRCommentItem[];
  checksStatus: {
    status: string;
    total: number;
    passed: number;
    failed: number;
  };
}

export interface GitHubUser {
  login: string;
  id: number;
  name: string;
}

const functionHeaders = () => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${supabaseAnonKey}`,
});

// ─── Token & Auth Storage Functions ──────────────────────────────────────────

export async function fetchUserGithubToken(userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("user_tokens")
    .select("github_token")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) return null;
  return data?.github_token || null;
}

export async function saveUserGithubToken(userId: string, token: string): Promise<void> {
  const { error } = await supabase
    .from("user_tokens")
    .upsert({ user_id: userId, github_token: token, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) throw new Error(error.message);
}

export async function deleteUserGithubToken(userId: string): Promise<void> {
  const { error } = await supabase.from("user_tokens").delete().eq("user_id", userId);
  if (error) throw new Error(error.message);
}

// ─── Solver Sessions & Messages ─────────────────────────────────────────────

export async function fetchUserSolverSessions(userId?: string): Promise<IssueSolverSession[]> {
  let query = supabase
    .from("issue_solver_sessions")
    .select("*")
    .order("updated_at", { ascending: false });
  if (userId) query = query.eq("user_id", userId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data || []) as IssueSolverSession[];
}

export async function fetchSolverMessages(sessionId: string, stageContext?: "pre_approval" | "post_pr"): Promise<IssueSolverMessage[]> {
  let query = supabase
    .from("issue_solver_messages")
    .select("*")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true });
  if (stageContext) query = query.eq("stage_context", stageContext);
  const { data, error } = await query;
  if (error) return [];
  return (data || []) as IssueSolverMessage[];
}

export async function saveSolverMessage(
  sessionId: string,
  role: "user" | "assistant",
  content: string,
  diffSnapshot?: string | null,
  stageContext: "pre_approval" | "post_pr" = "pre_approval",
  userId?: string | null
): Promise<IssueSolverMessage> {
  const { data, error } = await supabase
    .from("issue_solver_messages")
    .insert({
      session_id: sessionId,
      user_id: userId || null,
      role,
      content,
      diff_snapshot: diffSnapshot || null,
      stage_context: stageContext,
    })
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data as IssueSolverMessage;
}

export async function createSolverSession(
  repoId: string,
  githubUrl: string,
  issueNumber: number | null,
  issueText: string,
  userId?: string | null
): Promise<IssueSolverSession> {
  const res = await fetch(`${functionBase}/solve-issue`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "create_session", repo_id: repoId, github_url: githubUrl, issue_number: issueNumber, issue_text: issueText, user_id: userId || null }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `create_session failed (${res.status})`);
  return data.session as IssueSolverSession;
}

export async function locateIssue(sessionId: string): Promise<IssueSolverSession["analysis"]> {
  const res = await fetch(`${functionBase}/solve-issue`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "locate", session_id: sessionId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `locate failed (${res.status})`);
  return data.analysis;
}

export async function proposeFix(sessionId: string, feedback?: string): Promise<{ diff: string; reasoning: string }> {
  const res = await fetch(`${functionBase}/solve-issue`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "propose_fix", session_id: sessionId, feedback }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `propose_fix failed (${res.status})`);
  return { diff: data.diff, reasoning: data.reasoning };
}

export async function approveFix(sessionId: string): Promise<void> {
  const res = await fetch(`${functionBase}/solve-issue`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "approve_fix", session_id: sessionId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `approve_fix failed (${res.status})`);
}

export async function getSolverSession(sessionId: string): Promise<IssueSolverSession | null> {
  const res = await fetch(`${functionBase}/solve-issue`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "get_session", session_id: sessionId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `get_session failed (${res.status})`);
  return data.session as IssueSolverSession | null;
}

export async function getGitHubUser(githubToken: string): Promise<GitHubUser> {
  const res = await fetch(`${functionBase}/github-action`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "get_user", github_token: githubToken }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `get_user failed (${res.status})`);
  return data as GitHubUser;
}

export async function applyToFork(githubToken: string, sessionId: string): Promise<{
  branch_name: string;
  branch_url: string;
  commit_sha: string;
  fork_full_name: string;
}> {
  const res = await fetch(`${functionBase}/github-action`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "apply_to_fork", session_id: sessionId, github_token: githubToken }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `apply_to_fork failed (${res.status})`);
  return data;
}

export async function openPR(githubToken: string, sessionId: string): Promise<{ pr_url: string; pr_number: number }> {
  const res = await fetch(`${functionBase}/github-action`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "open_pr", session_id: sessionId, github_token: githubToken }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `open_pr failed (${res.status})`);
  return data;
}

export async function getPRDetails(githubToken: string, sessionId: string): Promise<PRDetailsResponse> {
  const res = await fetch(`${functionBase}/github-action`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "get_pr_details", session_id: sessionId, github_token: githubToken }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `get_pr_details failed (${res.status})`);
  return data as PRDetailsResponse;
}

export async function pushPRRevision(githubToken: string, sessionId: string, commitMessage?: string, customDiff?: string): Promise<{ success: boolean; commit_sha: string }> {
  const res = await fetch(`${functionBase}/github-action`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "push_revision", session_id: sessionId, github_token: githubToken, commit_message: commitMessage, diff: customDiff }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `push_revision failed (${res.status})`);
  return data;
}

export async function postPRComment(githubToken: string, sessionId: string, commentBody: string): Promise<{ comment_url: string }> {
  const res = await fetch(`${functionBase}/github-action`, {
    method: "POST",
    headers: functionHeaders(),
    body: JSON.stringify({ action: "post_pr_comment", session_id: sessionId, github_token: githubToken, comment_body: commentBody }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `post_pr_comment failed (${res.status})`);
  return data;
}

