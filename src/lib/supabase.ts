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
