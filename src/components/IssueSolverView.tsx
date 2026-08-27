import { useState, useCallback, useEffect, useRef } from "react";
import {
  Github,
  Search,
  Loader2,
  AlertCircle,
  FileCode2,
  Network,
  GitBranch,
  GitPullRequest,
  Check,
  X,
  RefreshCw,
  ArrowRight,
  ChevronLeft,
  Wrench,
  ExternalLink,
  Lock,
  Key,
} from "lucide-react";
import {
  analyzeRepo,
  buildGraph,
  chunkFiles,
  embedChunks,
  fetchRepo,
  createSolverSession,
  locateIssue,
  proposeFix,
  approveFix,
  getSolverSession,
  getGitHubUser,
  applyToFork,
  openPR,
  type Repo,
  type IssueSolverSession,
} from "@/lib/supabase";

type Stage = "input" | "analyzing" | "issue" | "locating" | "locate_result" | "proposing" | "fix_result" | "forking" | "fork_result" | "opening_pr" | "pr_result";

const LOADING_STEPS = [
  "Cloning repo...",
  "Parsing files...",
  "Building dependency graph...",
  "Embedding code...",
];

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.replace(/\.git$/, "").replace(/^\//, "");
  } catch {
    return url;
  }
}

export default function IssueSolverView({ onHome }: { onHome: () => void }) {
  const [stage, setStage] = useState<Stage>("input");
  const [repoUrl, setRepoUrl] = useState("");
  const [repoId, setRepoId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [session, setSession] = useState<IssueSolverSession | null>(null);

  // Issue input
  const [issueMode, setIssueMode] = useState<"number" | "text">("text");
  const [issueNumber, setIssueNumber] = useState("");
  const [issueText, setIssueText] = useState("");

  // Fix feedback
  const [feedback, setFeedback] = useState("");

  // Submitting state for issue stage (stage narrows inside JSX blocks)
  const [submitting, setSubmitting] = useState(false);

  // GitHub auth
  const [githubToken, setGithubToken] = useState("");
  const [githubUser, setGithubUser] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState("");

  // Analysis result
  const [analysis, setAnalysis] = useState<IssueSolverSession["analysis"]>(null);
  const [diff, setDiff] = useState<string>("");
  const [reasoning, setReasoning] = useState<string>("");
  const [forkResult, setForkResult] = useState<{ branch_url: string; branch_name: string } | null>(null);
  const [prResult, setPrResult] = useState<{ pr_url: string; pr_number: number } | null>(null);

  const refreshSession = useCallback(async () => {
    if (!sessionId) return;
    try {
      const s = await getSolverSession(sessionId);
      if (s) setSession(s);
    } catch { /* ignore */ }
  }, [sessionId]);

  // ─── Stage 1: Analyze repo ──────────────────────────────────────────────
  const handleAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoUrl.trim()) return;
    setError(null);
    setStage("analyzing");

    try {
      // Check if repo already analyzed
      let result = await analyzeRepo(repoUrl.trim());
      const rId = result.repo_id;
      setRepoId(rId);

      // Poll for completion
      let repo: Repo | null = null;
      for (let i = 0; i < 120; i++) {
        repo = await fetchRepo(rId);
        if (repo?.status === "complete") break;
        if (repo?.status === "failed") throw new Error("Analysis failed");
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (!repo || repo.status !== "complete") throw new Error("Analysis timed out");

      // Build graph + chunks + embeddings (reuse existing pipeline)
      await buildGraph(rId);
      await chunkFiles(rId);
      await embedChunks(rId);

      setStage("issue");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start analysis");
      setStage("input");
    }
  };

  // ─── Stage 2: Submit issue ──────────────────────────────────────────────
  const handleSubmitIssue = async () => {
    if (!repoId || !repoUrl) return;
    setError(null);
    setSubmitting(true);

    try {
      const num = issueMode === "number" && issueNumber.trim() ? parseInt(issueNumber.trim(), 10) : null;
      const text = issueMode === "text" ? issueText.trim() : "";

      const s = await createSolverSession(repoId, repoUrl, num, text);
      setSessionId(s.id);
      setSession(s);

      // Stage 3: Locate & Explain
      const result = await locateIssue(s.id);
      setAnalysis(result);
      setStage("locate_result");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to analyze issue");
    } finally {
      setSubmitting(false);
    }
  };

  // ─── Stage 3 → 4: Confirm location, propose fix ──────────────────────────
  const handleConfirmLocation = async () => {
    if (!sessionId) return;
    setError(null);
    setStage("proposing");

    try {
      const result = await proposeFix(sessionId);
      setDiff(result.diff);
      setReasoning(result.reasoning);
      setStage("fix_result");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate fix");
      setStage("locate_result");
    }
  };

  const handleRequestChanges = async () => {
    if (!sessionId || !feedback.trim()) return;
    setError(null);
    setStage("proposing");

    try {
      const result = await proposeFix(sessionId, feedback);
      setDiff(result.diff);
      setReasoning(result.reasoning);
      setFeedback("");
      setStage("fix_result");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to regenerate fix");
      setStage("fix_result");
    }
  };

  // ─── Stage 4 gate: Approve fix ──────────────────────────────────────────
  const handleApproveFix = async () => {
    if (!sessionId) return;
    setError(null);
    try {
      await approveFix(sessionId);
      setStage("forking");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve fix");
    }
  };

  // ─── GitHub auth ─────────────────────────────────────────────────────────
  const handleGitHubAuth = async () => {
    setError(null);
    if (!tokenInput.trim()) return;
    try {
      const user = await getGitHubUser(tokenInput.trim());
      setGithubToken(tokenInput.trim());
      setGithubUser(user.login);
    } catch (err) {
      setError(err instanceof Error ? err.message : "GitHub authentication failed");
    }
  };

  // ─── Stage 5a: Apply to fork ─────────────────────────────────────────────
  const handleApplyToFork = async () => {
    if (!sessionId || !githubToken) return;
    setError(null);
    setStage("forking");

    try {
      const result = await applyToFork(githubToken, sessionId);
      setForkResult({ branch_url: result.branch_url, branch_name: result.branch_name });
      setStage("fork_result");
      refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply fix to fork");
      setStage("fork_result");
    }
  };

  // Auto-trigger the fork/push once the user has authenticated with GitHub
  // and we're sitting in the "forking" stage. Previously nothing called
  // handleApplyToFork here, so the UI showed a permanent spinner with no
  // request ever sent. hasTriggeredForkRef guards against re-firing on
  // re-renders (e.g. refreshSession updates) and against double-firing if
  // the user re-authenticates.
  const hasTriggeredForkRef = useRef(false);
  useEffect(() => {
    if (githubUser && githubToken && stage === "forking" && !hasTriggeredForkRef.current) {
      hasTriggeredForkRef.current = true;
      handleApplyToFork();
    }
  }, [githubUser, githubToken, stage]);

  // ─── Stage 5b: Open PR ───────────────────────────────────────────────────
  const handleOpenPR = async () => {
    if (!sessionId || !githubToken) return;
    setError(null);
    setStage("opening_pr");

    try {
      const result = await openPR(githubToken, sessionId);
      setPrResult({ pr_url: result.pr_url, pr_number: result.pr_number });
      setStage("pr_result");
      refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to open PR");
      setStage("fork_result");
    }
  };

  return (
    <div className="min-h-screen bg-[#e9e9ec] text-[#263b59] flex flex-col">
      <header className="border-b border-[#d8dce3]">
        <div className="max-w-5xl mx-auto px-6 py-5 flex items-center gap-2.5">
          <Network className="w-6 h-6 text-[#6c3478]" />
          <span className="font-mono text-lg font-semibold tracking-tight text-[#263b59]">CodeMap</span>
          <span className="text-sm text-[#7890aa] font-mono ml-2">/ Solve an Issue</span>
          <button onClick={onHome} className="ml-auto flex items-center gap-1.5 text-sm text-[#637895] hover:text-[#6c3478] transition font-mono">
            <ChevronLeft className="w-4 h-4" />
            Back to home
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-3xl mx-auto w-full px-6 py-12">
        {/* Progress indicator */}
        <StageIndicator stage={stage} />

        {error && (
          <div className="mb-6 flex items-center gap-2 text-rose-400 text-sm bg-rose-500/10 border border-rose-500/20 rounded-lg px-4 py-3">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="font-mono">{error}</span>
            <button onClick={() => setError(null)} className="ml-auto text-rose-400/60 hover:text-rose-400">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* ─── Stage 1: Repo input ─── */}
        {(stage === "input" || stage === "analyzing") && (
          <div className="space-y-6">
            <div className="text-center">
              <h1 className="text-3xl font-semibold tracking-tight text-[#263b59] mb-3">
                Solve an <span className="text-[#6c3478]">Issue</span>
              </h1>
              <p className="text-[#637895] text-base max-w-xl mx-auto">
                Paste a GitHub repo URL. CodeMap will analyze the codebase, locate the files behind your issue, propose a fix, and open a pull request — all with your approval at every step.
              </p>
            </div>

            <form onSubmit={handleAnalyze} className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Github className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-[#7890aa]" />
                <input
                  type="url"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://github.com/owner/repo"
                  disabled={stage === "analyzing"}
                  className="w-full pl-11 pr-4 py-3.5 rounded-lg bg-[#f8f8f9] border border-[#c9ced8] text-[#263b59] placeholder-slate-500 font-mono text-sm focus:outline-none focus:border-[#6c3478]/60 focus:ring-1 focus:ring-[#6c3478]/30 transition"
                />
              </div>
              <button
                type="submit"
                disabled={stage === "analyzing" || !repoUrl.trim()}
                className="px-6 py-3.5 rounded-lg bg-[#607ba7] hover:bg-[#526d99] disabled:opacity-40 disabled:cursor-not-allowed text-[#263b59] font-semibold text-sm flex items-center justify-center gap-2 transition"
              >
                {stage === "analyzing" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                {stage === "analyzing" ? "Analyzing..." : "Analyze"}
              </button>
            </form>

            {stage === "analyzing" && (
              <div className="max-w-md mx-auto space-y-4 pt-4">
                {LOADING_STEPS.map((step, i) => {
                  const isLoading = i === 1; // Show "Parsing files..." as active during analysis
                  return (
                    <div key={step} className="flex items-center gap-3">
                      <div className="w-6 h-6 flex items-center justify-center shrink-0">
                        {isLoading ? (
                          <Loader2 className="w-5 h-5 text-[#6c3478] animate-spin" />
                        ) : (
                          <div className="w-2.5 h-2.5 rounded-full border border-[#9aaabd]" />
                        )}
                      </div>
                      <span className="font-mono text-sm text-[#7890aa]">{step}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ─── Stage 2: Issue input ─── */}
        {stage === "issue" && (
          <div className="space-y-6">
            <div className="flex items-center gap-2 text-[#637895] text-sm">
              <Github className="w-4 h-4" />
              <span className="font-mono">{shortUrl(repoUrl)}</span>
              <span className="text-emerald-400 text-xs px-2 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/15 font-mono">analyzed</span>
            </div>

            <div>
              <h2 className="text-xl font-semibold text-[#263b59] mb-2">Describe the Issue</h2>
              <p className="text-[#637895] text-sm mb-4">Provide a GitHub issue number or describe the problem in your own words.</p>
            </div>

            <div className="flex gap-2 mb-4">
              <button
                onClick={() => setIssueMode("text")}
                className={`px-4 py-2 rounded-lg text-sm font-mono transition ${issueMode === "text" ? "bg-[#607ba7]/15 text-[#6c3478] border border-[#6c3478]/30" : "bg-[#f8f8f9] text-[#637895] border border-[#d8dce3]"}`}
              >
                Free Text
              </button>
              <button
                onClick={() => setIssueMode("number")}
                className={`px-4 py-2 rounded-lg text-sm font-mono transition ${issueMode === "number" ? "bg-[#607ba7]/15 text-[#6c3478] border border-[#6c3478]/30" : "bg-[#f8f8f9] text-[#637895] border border-[#d8dce3]"}`}
              >
                Issue Number
              </button>
            </div>

            {issueMode === "text" ? (
              <textarea
                value={issueText}
                onChange={(e) => setIssueText(e.target.value)}
                placeholder="Describe the issue: what's wrong, what you expected, steps to reproduce..."
                rows={6}
                className="w-full px-4 py-3 rounded-lg bg-[#f8f8f9] border border-[#c9ced8] text-[#263b59] placeholder-slate-500 font-mono text-sm focus:outline-none focus:border-[#6c3478]/60 focus:ring-1 focus:ring-[#6c3478]/30 transition resize-none"
              />
            ) : (
              <input
                type="number"
                value={issueNumber}
                onChange={(e) => setIssueNumber(e.target.value)}
                placeholder="e.g. 42"
                className="w-full px-4 py-3 rounded-lg bg-[#f8f8f9] border border-[#c9ced8] text-[#263b59] placeholder-slate-500 font-mono text-sm focus:outline-none focus:border-[#6c3478]/60 focus:ring-1 focus:ring-[#6c3478]/30 transition"
              />
            )}

            <button
              onClick={handleSubmitIssue}
              disabled={submitting || (issueMode === "text" ? !issueText.trim() : !issueNumber.trim())}
              className="px-6 py-3 rounded-lg bg-[#607ba7] hover:bg-[#526d99] disabled:opacity-40 disabled:cursor-not-allowed text-[#263b59] font-semibold text-sm flex items-center gap-2 transition"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
              {submitting ? "Locating..." : "Locate & Explain"}
            </button>

            {submitting && (
              <div className="flex flex-col items-center justify-center py-12 gap-4">
                <Loader2 className="w-8 h-8 text-[#6c3478] animate-spin" />
                <p className="font-mono text-sm text-[#637895]">Searching the codebase graph for relevant files...</p>
              </div>
            )}
          </div>
        )}

        {/* ─── Stage 3 result: Locate & Explain ─── */}
        {stage === "locate_result" && analysis && (
          <div className="space-y-6">
            <div className="flex items-center gap-2 text-[#637895] text-sm">
              <Github className="w-4 h-4" />
              <span className="font-mono">{shortUrl(repoUrl)}</span>
            </div>

            <div>
              <h2 className="text-xl font-semibold text-[#263b59] mb-2 flex items-center gap-2">
                <FileCode2 className="w-5 h-5 text-[#6c3478]" />
                Implicated Files & Root Cause
              </h2>
            </div>

            {/* Implicated files chips */}
            {analysis.implicated_files && analysis.implicated_files.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {analysis.implicated_files.map((f, i) => (
                  <div key={i} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#f8f8f9] border border-[#c9ced8] text-xs font-mono text-[#496684]">
                    <FileCode2 className="w-3.5 h-3.5 text-[#6c3478]/70" />
                    {f.filepath}
                    {f.name && <span className="text-[#7890aa]">·{f.name}</span>}
                    <span className="text-[#7890aa]">L{f.start_line}-{f.end_line}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Graph context */}
            {analysis.graph_context && analysis.graph_context.length > 0 && (
              <div className="rounded-lg border border-[#d8dce3] bg-[#f5f5f6] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[#d8dce3] bg-[#f8f8f9]">
                  <span className="text-xs font-mono uppercase tracking-wider text-[#637895] flex items-center gap-1.5">
                    <Network className="w-3.5 h-3.5" />
                    Dependency Graph Context
                  </span>
                </div>
                <pre className="px-4 py-3 overflow-x-auto text-xs font-mono text-[#637895] whitespace-pre-wrap">{analysis.graph_context.join("\n\n")}</pre>
              </div>
            )}

            {/* Explanation */}
            <div className="rounded-lg border border-[#d8dce3] bg-[#f5f5f6] p-5">
              <div className="prose-invert max-w-none">
                <SimpleMarkdown content={analysis.explanation} />
              </div>
            </div>

            {/* Approval gate */}
            <div className="rounded-lg border border-[#6c3478]/20 bg-[#607ba7]/5 p-5">
              <p className="text-sm text-[#496684] mb-4">Does this look like the right area? Confirm to generate a fix, or go back and refine the issue description.</p>
              <div className="flex gap-3">
                <button
                  onClick={handleConfirmLocation}
                  className="px-5 py-2.5 rounded-lg bg-[#607ba7] hover:bg-[#526d99] text-[#263b59] font-semibold text-sm flex items-center gap-2 transition"
                >
                  <Check className="w-4 h-4" />
                  Yes, generate a fix
                </button>
                <button
                  onClick={() => { setStage("issue"); setSessionId(null); }}
                  className="px-5 py-2.5 rounded-lg border border-[#c9ced8] text-[#496684] hover:text-[#6c3478] hover:border-[#6c3478]/40 text-sm font-mono flex items-center gap-2 transition"
                >
                  <X className="w-4 h-4" />
                  No, refine issue
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ─── Stage 4: Proposing fix ─── */}
        {stage === "proposing" && (
          <div className="flex flex-col items-center justify-center py-24 gap-4">
            <Loader2 className="w-8 h-8 text-[#6c3478] animate-spin" />
            <p className="font-mono text-sm text-[#637895]">Generating a patch...</p>
          </div>
        )}

        {/* ─── Stage 4 result: Proposed fix ─── */}
        {stage === "fix_result" && (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-semibold text-[#263b59] mb-2 flex items-center gap-2">
                <Wrench className="w-5 h-5 text-[#6c3478]" />
                Proposed Fix
              </h2>
            </div>

            {/* Diff viewer */}
            {diff && (
              <div className="rounded-lg border border-[#d8dce3] bg-[#f5f5f6] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[#d8dce3] bg-[#f8f8f9]">
                  <span className="text-xs font-mono uppercase tracking-wider text-[#637895]">Unified Diff</span>
                </div>
                <pre className="px-4 py-3 overflow-x-auto text-xs font-mono leading-relaxed">
                  {diff.split("\n").map((line, i) => {
                    let color = "text-[#496684]";
                    let bg = "";
                    if (line.startsWith("+") && !line.startsWith("+++")) { color = "text-emerald-400"; bg = "bg-emerald-500/5"; }
                    else if (line.startsWith("-") && !line.startsWith("---")) { color = "text-rose-400"; bg = "bg-rose-500/5"; }
                    else if (line.startsWith("@@")) { color = "text-sky-400"; }
                    else if (line.startsWith("---") || line.startsWith("+++")) { color = "text-[#7890aa]"; }
                    return <div key={i} className={`${color} ${bg} px-2`}>{line || " "}</div>;
                  })}
                </pre>
              </div>
            )}

            {/* Reasoning */}
            {reasoning && (
              <div className="rounded-lg border border-[#d8dce3] bg-[#f5f5f6] p-5">
                <h3 className="text-sm font-semibold text-[#263b59] mb-2 flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5 text-[#6c3478]" />
                  Reasoning
                </h3>
                <div className="text-sm text-[#496684] leading-relaxed">
                  <SimpleMarkdown content={reasoning} />
                </div>
              </div>
            )}

            {/* How to verify */}
            <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-4">
              <p className="text-xs font-mono text-amber-400/80 flex items-start gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span>CodeMap does not run tests automatically. Review the diff carefully and run the relevant tests locally before approving.</span>
              </p>
            </div>

            {/* Feedback loop */}
            <div className="space-y-3">
              <textarea
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="Request changes — describe what should be different..."
                rows={3}
                className="w-full px-4 py-3 rounded-lg bg-[#f8f8f9] border border-[#c9ced8] text-[#263b59] placeholder-slate-500 font-mono text-sm focus:outline-none focus:border-[#6c3478]/60 focus:ring-1 focus:ring-[#6c3478]/30 transition resize-none"
              />
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={handleApproveFix}
                  className="px-5 py-2.5 rounded-lg bg-[#607ba7] hover:bg-[#526d99] text-[#263b59] font-semibold text-sm flex items-center gap-2 transition"
                >
                  <Check className="w-4 h-4" />
                  Approve Fix
                </button>
                <button
                  onClick={handleRequestChanges}
                  disabled={!feedback.trim()}
                  className="px-5 py-2.5 rounded-lg border border-[#c9ced8] text-[#496684] hover:text-[#6c3478] hover:border-[#6c3478]/40 disabled:opacity-40 text-sm font-mono flex items-center gap-2 transition"
                >
                  <RefreshCw className="w-4 h-4" />
                  Request Changes
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ─── Stage 5a: GitHub auth + apply to fork ─── */}
        {(stage === "forking" || stage === "fork_result") && (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-semibold text-[#263b59] mb-2 flex items-center gap-2">
                <GitBranch className="w-5 h-5 text-[#6c3478]" />
                Apply to Fork
              </h2>
              <p className="text-[#637895] text-sm">Your fix is approved. To push it to GitHub, authorize with a GitHub token that has repo scope.</p>
            </div>

            {/* GitHub auth */}
            {!githubUser ? (
              <div className="rounded-lg border border-[#d8dce3] bg-[#f5f5f6] p-5 space-y-4">
                <div className="flex items-center gap-2 text-[#496684] text-sm">
                  <Key className="w-4 h-4 text-amber-400" />
                  <span>Enter a GitHub Personal Access Token (repo scope)</span>
                </div>
                <input
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="ghp_..."
                  className="w-full px-4 py-3 rounded-lg bg-[#f8f8f9] border border-[#c9ced8] text-[#263b59] placeholder-slate-500 font-mono text-sm focus:outline-none focus:border-[#6c3478]/60 focus:ring-1 focus:ring-[#6c3478]/30 transition"
                />
                <button
                  onClick={handleGitHubAuth}
                  disabled={!tokenInput.trim()}
                  className="px-5 py-2.5 rounded-lg bg-[#607ba7] hover:bg-[#526d99] disabled:opacity-40 text-[#263b59] font-semibold text-sm flex items-center gap-2 transition"
                >
                  <Lock className="w-4 h-4" />
                  Authenticate
                </button>
                <p className="text-xs text-[#7890aa] font-mono">
                  The token is used only for this session to fork the repo and push your fix. It is not stored.
                </p>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-sm text-emerald-400 font-mono">
                <Check className="w-4 h-4" />
                Authenticated as {githubUser}
              </div>
            )}

            {/* Apply to fork */}
            {githubUser && !forkResult && stage === "forking" && (
              <div className="flex flex-col items-center justify-center py-12 gap-4">
                <Loader2 className="w-8 h-8 text-[#6c3478] animate-spin" />
                <p className="font-mono text-sm text-[#637895]">Forking repo and pushing fix...</p>
              </div>
            )}

            {githubUser && !forkResult && stage === "fork_result" && (
              <button
                onClick={handleApplyToFork}
                className="px-5 py-2.5 rounded-lg bg-[#607ba7] hover:bg-[#526d99] text-[#263b59] font-semibold text-sm flex items-center gap-2 transition"
              >
                <GitBranch className="w-4 h-4" />
                Fork & Push Fix
              </button>
            )}

            {/* Fork result */}
            {forkResult && (
              <div className="space-y-4">
                <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-5">
                  <div className="flex items-center gap-2 text-emerald-400 text-sm font-mono mb-3">
                    <Check className="w-4 h-4" />
                    Fix pushed to branch: {forkResult.branch_name}
                  </div>
                  <a
                    href={forkResult.branch_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-[#6c3478] hover:text-[#6c3478] text-sm font-mono transition"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    View branch on GitHub
                  </a>
                </div>

                {/* Stage 5b gate: separate approval for PR */}
                <div className="rounded-lg border border-[#6c3478]/20 bg-[#607ba7]/5 p-5">
                  <p className="text-sm text-[#496684] mb-4">The fix is on your fork. Would you like to open a pull request against the upstream repo?</p>
                  <button
                    onClick={handleOpenPR}
                    className="px-5 py-2.5 rounded-lg bg-[#607ba7] hover:bg-[#526d99] text-[#263b59] font-semibold text-sm flex items-center gap-2 transition"
                  >
                    <GitPullRequest className="w-4 h-4" />
                    Open Pull Request
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ─── Stage 5b: Opening PR ─── */}
        {stage === "opening_pr" && (
          <div className="flex flex-col items-center justify-center py-12 gap-4">
            <Loader2 className="w-8 h-8 text-[#6c3478] animate-spin" />
            <p className="font-mono text-sm text-[#637895]">Opening pull request...</p>
          </div>
        )}

        {/* ─── Stage 5b result: PR opened ─── */}
        {stage === "pr_result" && prResult && (
          <div className="space-y-6">
            <div>
              <h2 className="text-xl font-semibold text-[#263b59] mb-2 flex items-center gap-2">
                <GitPullRequest className="w-5 h-5 text-[#6c3478]" />
                Pull Request Opened
              </h2>
            </div>
            <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-5">
              <div className="flex items-center gap-2 text-emerald-400 text-sm font-mono mb-3">
                <Check className="w-4 h-4" />
                Pull Request #{prResult.pr_number} opened
              </div>
              <a
                href={prResult.pr_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-[#6c3478] hover:text-[#6c3478] text-sm font-mono transition"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                View PR on GitHub
              </a>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

// ─── Stage progress indicator ──────────────────────────────────────────────
function StageIndicator({ stage }: { stage: Stage }) {
  const stages = [
    { label: "Repo", key: "repo" },
    { label: "Issue", key: "issue" },
    { label: "Locate", key: "locate" },
    { label: "Fix", key: "fix" },
    { label: "Fork", key: "fork" },
    { label: "PR", key: "pr" },
  ];

  const stageMap: Record<Stage, number> = {
    input: 0, analyzing: 0,
    issue: 1,
    locating: 2, locate_result: 2,
    proposing: 3, fix_result: 3,
    forking: 4, fork_result: 4,
    opening_pr: 5, pr_result: 5,
  };

  const currentIdx = stageMap[stage] ?? 0;

  return (
    <div className="flex items-center gap-2 mb-10 flex-wrap">
      {stages.map((s, i) => (
        <div key={s.key} className="flex items-center gap-2">
          <div
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-mono transition ${
              i < currentIdx
                ? "bg-[#607ba7]/15 text-[#6c3478] border border-[#6c3478]/30"
                : i === currentIdx
                ? "bg-[#607ba7]/20 text-[#6c3478] border border-[#6c3478]/40"
                : "bg-[#f8f8f9] text-[#8ea1b8] border border-[#d8dce3]"
            }`}
          >
            {i < currentIdx && <Check className="w-3 h-3" />}
            {i === currentIdx && <Loader2 className="w-3 h-3 animate-spin" />}
            {s.label}
          </div>
          {i < stages.length - 1 && (
            <div className={`w-4 h-px ${i < currentIdx ? "bg-[#607ba7]/30" : "bg-white/5"}`} />
          )}
        </div>
      ))}
    </div>
  );
}

// ─── Simple markdown renderer (reuses the same style as App.tsx) ────────────
function SimpleMarkdown({ content }: { content: string }) {
  const blocks = parseMd(content);
  return (
    <div className="space-y-3 text-[#496684]">
      {blocks.map((block, i) => {
        switch (block.type) {
          case "h1": return <h1 key={i} className="text-2xl font-semibold text-[#263b59] mt-6 mb-2">{block.text}</h1>;
          case "h2": return <h2 key={i} className="text-xl font-semibold text-[#263b59] mt-5 mb-2">{block.text}</h2>;
          case "h3": return <h3 key={i} className="text-lg font-semibold text-[#6c3478] mt-4 mb-1.5">{block.text}</h3>;
          case "h4": return <h4 key={i} className="text-base font-semibold text-[#263b59] mt-3 mb-1">{block.text}</h4>;
          case "ul": return <ul key={i} className="list-disc list-inside space-y-1 text-sm text-[#496684] ml-2">{block.items!.map((it, j) => <li key={j}>{renderInline(it)}</li>)}</ul>;
          case "ol": return <ol key={i} className="list-decimal list-inside space-y-1 text-sm text-[#496684] ml-2">{block.items!.map((it, j) => <li key={j}>{renderInline(it)}</li>)}</ol>;
          case "code": return <pre key={i} className="px-4 py-3 rounded-lg bg-[#e4e5e9] border border-[#d8dce3] overflow-x-auto text-xs font-mono text-[#496684]">{block.text}</pre>;
          case "p": default: return <p key={i} className="text-sm leading-relaxed">{renderInline(block.text)}</p>;
        }
      })}
    </div>
  );
}

type MdBlock =
  | { type: "h1" | "h2" | "h3" | "h4" | "p" | "code"; text: string }
  | { type: "ul" | "ol"; items: string[] };

function parseMd(md: string): MdBlock[] {
  const lines = md.split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) { codeLines.push(lines[i]); i++; }
      i++;
      blocks.push({ type: "code", text: codeLines.join("\n") });
      continue;
    }
    if (/^####\s/.test(line)) { blocks.push({ type: "h4", text: line.replace(/^####\s/, "") }); i++; continue; }
    if (/^###\s/.test(line)) { blocks.push({ type: "h3", text: line.replace(/^###\s/, "") }); i++; continue; }
    if (/^##\s/.test(line)) { blocks.push({ type: "h2", text: line.replace(/^##\s/, "") }); i++; continue; }
    if (/^#\s/.test(line)) { blocks.push({ type: "h1", text: line.replace(/^#\s/, "") }); i++; continue; }
    if (/^\s*[-*]\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*]\s/, "")); i++; }
      blocks.push({ type: "ul", items });
      continue;
    }
    if (/^\s*\d+\.\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s/.test(lines[i])) { items.push(lines[i].replace(/^\s*\d+\.\s/, "")); i++; }
      blocks.push({ type: "ol", items });
      continue;
    }
    if (line.trim() === "") { i++; continue; }
    const paraLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !/^#{1,4}\s/.test(lines[i]) && !/^\s*[-*]\s/.test(lines[i]) && !/^\s*\d+\.\s/.test(lines[i]) && !lines[i].trim().startsWith("```")) {
      paraLines.push(lines[i]); i++;
    }
    blocks.push({ type: "p", text: paraLines.join(" ") });
  }
  return blocks;
}

function renderInline(text: string): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let remaining = text;
  let key = 0;
  while (remaining.length > 0) {
    const boldMatch = remaining.match(/\*\*(.+?)\*\*/);
    const codeMatch = remaining.match(/`([^`]+)`/);
    const boldIdx = boldMatch ? remaining.indexOf(boldMatch[0]) : -1;
    const codeIdx = codeMatch ? remaining.indexOf(codeMatch[0]) : -1;
    if (boldIdx === -1 && codeIdx === -1) { parts.push(remaining); break; }
    if (codeIdx !== -1 && (boldIdx === -1 || codeIdx < boldIdx)) {
      parts.push(remaining.slice(0, codeIdx));
      parts.push(<code key={key++} className="px-1.5 py-0.5 rounded bg-[#e4e5e9] border border-[#c9ced8] text-[#6c3478] font-mono text-xs">{codeMatch![1]}</code>);
      remaining = remaining.slice(codeIdx + codeMatch![0].length);
    } else {
      parts.push(remaining.slice(0, boldIdx));
      parts.push(<strong key={key++} className="font-semibold text-[#263b59]">{boldMatch![1]}</strong>);
      remaining = remaining.slice(boldIdx + boldMatch![0].length);
    }
  }
  return parts;
}
