import { useState, useCallback, useEffect, useRef } from "react";
import { type User } from "@supabase/supabase-js";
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
  ChevronLeft,
  Wrench,
  ExternalLink,
  Lock,
  Key,
  MessageSquare,
  Send,
  Clock,
  ShieldCheck,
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
  fetchUserGithubToken,
  fetchUserSolverSessions,
  fetchSolverMessages,
  saveSolverMessage,
  getPRDetails,
  pushPRRevision,
  postPRComment,
  type Repo,
  type IssueSolverSession,
  type IssueSolverMessage,
  type PRDetailsResponse,
} from "@/lib/supabase";

type Stage =
  | "input"
  | "analyzing"
  | "issue"
  | "locating"
  | "locate_result"
  | "proposing"
  | "fix_result"
  | "forking"
  | "fork_result"
  | "opening_pr"
  | "pr_result";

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

interface IssueSolverViewProps {
  user: User | null;
  onHome: () => void;
  onRequireAuth?: () => void;
}

export default function IssueSolverView({ user, onHome, onRequireAuth }: IssueSolverViewProps) {
  const [stage, setStage] = useState<Stage>("input");
  const [repoUrl, setRepoUrl] = useState("");
  const [repoId, setRepoId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [session, setSession] = useState<IssueSolverSession | null>(null);

  // History & past sessions
  const [pastSessions, setPastSessions] = useState<IssueSolverSession[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Issue input
  const [issueMode, setIssueMode] = useState<"number" | "text">("text");
  const [issueNumber, setIssueNumber] = useState("");
  const [issueText, setIssueText] = useState("");

  // Submitting state
  const [submitting, setSubmitting] = useState(false);

  // GitHub auth
  const [githubToken, setGithubToken] = useState("");
  const [githubUser, setGithubUser] = useState<string | null>(null);

  // Analysis result
  const [analysis, setAnalysis] = useState<IssueSolverSession["analysis"]>(null);
  const [diff, setDiff] = useState<string>("");
  const [reasoning, setReasoning] = useState<string>("");
  const [forkResult, setForkResult] = useState<{ branch_url: string; branch_name: string } | null>(null);
  const [prResult, setPrResult] = useState<{ pr_url: string; pr_number: number } | null>(null);

  // Feedback Chat Threads Collapsible State
  const [showLocateChat, setShowLocateChat] = useState(true);
  const [showFixChat, setShowFixChat] = useState(true);
  const [showPostPRChat, setShowPostPRChat] = useState(true);

  // Stage 3 Locate Chat Thread
  const [locateMessages, setLocateMessages] = useState<IssueSolverMessage[]>([]);
  const [locateChatInput, setLocateChatInput] = useState("");
  const [sendingLocateChat, setSendingLocateChat] = useState(false);

  // Stage 4 Feedback Chat Threads
  const [fixMessages, setFixMessages] = useState<IssueSolverMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [sendingChat, setSendingChat] = useState(false);

  // Stage 5 Post-PR Activity
  const [prDetails, setPRDetails] = useState<PRDetailsResponse | null>(null);
  const [loadingPRDetails, setLoadingPRDetails] = useState(false);
  const [postPRInput, setPostPRInput] = useState("");
  const [sendingPostPR, setSendingPostPR] = useState(false);
  const [postPRMessages, setPostPRMessages] = useState<IssueSolverMessage[]>([]);

  const chatEndRef = useRef<HTMLDivElement>(null);

  // Load history on mount or user change
  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const history = await fetchUserSolverSessions(user?.id);
      setPastSessions(history);
    } catch {
      /* ignore */
    } finally {
      setLoadingHistory(false);
    }
  }, [user]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // Load stored GitHub token if user is logged in
  useEffect(() => {
    if (!user) return;
    fetchUserGithubToken(user.id).then((t) => {
      if (t) {
        setGithubToken(t);
        getGitHubUser(t)
          .then((u) => {
            setGithubUser(u.login);
          })
          .catch(() => {
            // Token expired or invalid
          });
      }
    });
  }, [user]);

  // Auto-scroll chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [fixMessages, postPRMessages, locateMessages, sendingChat, sendingPostPR, sendingLocateChat]);

  // Resume past session
  const handleResumeSession = async (past: IssueSolverSession) => {
    setError(null);
    setSessionId(past.id);
    setSession(past);
    setRepoUrl(past.github_url);
    setRepoId(past.repo_id);

    if (past.analysis) setAnalysis(past.analysis);
    if (past.proposed_diff) setDiff(past.proposed_diff);
    if (past.diff_reasoning) setReasoning(past.diff_reasoning);

    if (past.branch_url && past.branch_name) {
      setForkResult({ branch_url: past.branch_url, branch_name: past.branch_name });
    }
    if (past.pr_url && past.pr_number) {
      setPrResult({ pr_url: past.pr_url, pr_number: past.pr_number });
    }

    // Load messages per stage
    const locMsgs = await fetchSolverMessages(past.id, "locate" as any);
    setLocateMessages(locMsgs);

    const preMsgs = await fetchSolverMessages(past.id, "pre_approval");
    setFixMessages(preMsgs);

    const postMsgs = await fetchSolverMessages(past.id, "post_pr");
    setPostPRMessages(postMsgs);

    // Map database stage to UI stage
    if (past.stage === "pr" || past.stage === "done" || past.pr_url) {
      setStage("pr_result");
      if (githubToken) fetchPRActivity(past.id, githubToken);
    } else if (past.stage === "fork" || past.branch_name) {
      setStage("fork_result");
    } else if (past.proposed_diff) {
      setStage("fix_result");
    } else if (past.analysis) {
      setStage("locate_result");
    } else {
      setStage("issue");
    }
  };

  const fetchPRActivity = async (sId: string, token: string) => {
    setLoadingPRDetails(true);
    try {
      const details = await getPRDetails(token, sId);
      setPRDetails(details);
    } catch {
      /* ignore */
    } finally {
      setLoadingPRDetails(false);
    }
  };

  // ─── Stage 1: Analyze repo ──────────────────────────────────────────────
  const handleAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoUrl.trim()) return;
    setError(null);
    setStage("analyzing");

    try {
      let result = await analyzeRepo(repoUrl.trim());
      const rId = result.repo_id;
      setRepoId(rId);

      let repo: Repo | null = null;
      for (let i = 0; i < 120; i++) {
        repo = await fetchRepo(rId);
        if (repo?.status === "complete") break;
        if (repo?.status === "failed") throw new Error("Analysis failed");
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (!repo || repo.status !== "complete") throw new Error("Analysis timed out");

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

      const s = await createSolverSession(repoId, repoUrl, num, text, user?.id);
      setSessionId(s.id);
      setSession(s);

      // Stage 3: Locate & Explain
      const result = await locateIssue(s.id);
      setAnalysis(result);
      setStage("locate_result");
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to analyze issue");
    } finally {
      setSubmitting(false);
    }
  };

  // ─── Stage 3: Locate Chat Feedback ─────────────────────────────────────
  const handleSendLocateChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionId || !locateChatInput.trim() || sendingLocateChat) return;

    const userText = locateChatInput.trim();
    setLocateChatInput("");
    setError(null);
    setSendingLocateChat(true);

    try {
      // 1. Save user message
      const uMsg = await saveSolverMessage(sessionId, "user", userText, null, "locate" as any, user?.id);
      setLocateMessages((prev) => [...prev, uMsg]);

      // 2. Re-trigger locate or propose reasoning refinement
      const updatedAnalysis = await locateIssue(sessionId);
      if (updatedAnalysis) setAnalysis(updatedAnalysis);

      // 3. Save assistant message
      const explanationText = updatedAnalysis?.explanation || "I have refined the root cause analysis based on your input.";
      const aMsg = await saveSolverMessage(
        sessionId,
        "assistant",
        explanationText,
        null,
        "locate" as any,
        user?.id
      );
      setLocateMessages((prev) => [...prev, aMsg]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to refine locate analysis");
    } finally {
      setSendingLocateChat(false);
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

      await saveSolverMessage(
        sessionId,
        "assistant",
        `Here is the proposed fix based on the issue analysis:\n\n${result.reasoning}`,
        result.diff,
        "pre_approval",
        user?.id
      );
      const msgs = await fetchSolverMessages(sessionId, "pre_approval");
      setFixMessages(msgs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate fix");
      setStage("locate_result");
    }
  };

  // ─── Feature 2: Stage 4 Feedback Chat ──────────────────────────────────────
  const handleSendFixChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionId || !chatInput.trim() || sendingChat) return;

    const userText = chatInput.trim();
    setChatInput("");
    setError(null);
    setSendingChat(true);

    try {
      const uMsg = await saveSolverMessage(sessionId, "user", userText, null, "pre_approval", user?.id);
      setFixMessages((prev) => [...prev, uMsg]);

      const result = await proposeFix(sessionId, userText);
      setDiff(result.diff);
      setReasoning(result.reasoning);

      const aMsg = await saveSolverMessage(
        sessionId,
        "assistant",
        result.reasoning || "I have updated the proposed diff based on your feedback.",
        result.diff,
        "pre_approval",
        user?.id
      );
      setFixMessages((prev) => [...prev, aMsg]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate revised fix");
    } finally {
      setSendingChat(false);
    }
  };

  // ─── Stage 4 gate: Approve fix ──────────────────────────────────────────
  const handleApproveFix = async () => {
    if (!sessionId) return;
    setError(null);
    try {
      await approveFix(sessionId);
      setStage("forking");

      if (githubToken) {
        handleApplyToFork(githubToken);
      } else {
        setStage("fork_result");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve fix");
    }
  };

  // ─── Stage 5a: Apply to fork ─────────────────────────────────────────────
  const handleApplyToFork = async (tokenToUse?: string) => {
    const token = tokenToUse || githubToken;
    if (!sessionId || !token) {
      setError("Please configure your GitHub Personal Access Token in Settings or Auth first.");
      setStage("fork_result");
      return;
    }
    setError(null);
    setStage("forking");

    try {
      const result = await applyToFork(token, sessionId);
      setForkResult({ branch_url: result.branch_url, branch_name: result.branch_name });
      setStage("fork_result");
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply fix to fork");
      setStage("fork_result");
    }
  };

  // ─── Stage 5b: Open PR ───────────────────────────────────────────────────
  const handleOpenPR = async () => {
    if (!sessionId || !githubToken) {
      setError("GitHub Personal Access Token required to open PR.");
      return;
    }
    setError(null);
    setStage("opening_pr");

    try {
      const result = await openPR(githubToken, sessionId);
      setPrResult({ pr_url: result.pr_url, pr_number: result.pr_number });
      setStage("pr_result");
      fetchPRActivity(sessionId, githubToken);
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to open PR");
      setStage("fork_result");
    }
  };

  // ─── Feature 3: Post-PR Activity & Revision Chat ──────────────────────────
  const handleSendPostPRChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionId || !postPRInput.trim() || sendingPostPR || !githubToken) return;

    const userText = postPRInput.trim();
    setPostPRInput("");
    setError(null);
    setSendingPostPR(true);

    try {
      const uMsg = await saveSolverMessage(sessionId, "user", userText, null, "post_pr", user?.id);
      setPostPRMessages((prev) => [...prev, uMsg]);

      const result = await proposeFix(sessionId, userText);
      setDiff(result.diff);

      const pushRes = await pushPRRevision(githubToken, sessionId, `fix: CodeMap revision for PR #${prResult?.pr_number || ''}`, result.diff);

      const aMsg = await saveSolverMessage(
        sessionId,
        "assistant",
        `Revised diff generated and pushed to branch! (Commit SHA: ${pushRes.commit_sha.slice(0, 7)})\n\n${result.reasoning}`,
        result.diff,
        "post_pr",
        user?.id
      );
      setPostPRMessages((prev) => [...prev, aMsg]);

      fetchPRActivity(sessionId, githubToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to process PR revision");
    } finally {
      setSendingPostPR(false);
    }
  };

  const handlePostCommentToGitHub = async (bodyText: string) => {
    if (!sessionId || !githubToken || !bodyText.trim()) return;
    try {
      await postPRComment(githubToken, sessionId, bodyText);
      fetchPRActivity(sessionId, githubToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to post comment to GitHub");
    }
  };

  // Jump to stage step on click
  const handleSelectStage = (key: string) => {
    if (key === "repo") setStage("input");
    if (key === "issue") setStage("issue");
    if (key === "locate" && (analysis || session)) setStage("locate_result");
    if (key === "fix" && (diff || session)) setStage("fix_result");
    if (key === "fork" && (forkResult || session)) setStage("fork_result");
    if (key === "pr" && (prResult || session)) setStage("pr_result");
  };

  return (
    <div className="space-y-8">
      {/* Header Bar */}
      <div className="flex items-center justify-between border-b border-[#1a2634] pb-5">
        <div>
          <h1 className="text-2xl font-bold font-mono text-white flex items-center gap-2.5">
            <Wrench className="w-6 h-6 text-[#25d5c2]" />
            Dependency Issue Solver
          </h1>
          <p className="text-xs text-[#8ea1b8] font-mono mt-1">
            Automated issue localization, interactive patch generation, and GitHub PR workflow.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {stage !== "input" && (
            <button
              onClick={() => {
                setStage("input");
                setSessionId(null);
                setSession(null);
              }}
              className="px-4 py-2 rounded-xl border border-[#1a2634] text-[#8ea1b8] hover:text-white font-mono text-xs flex items-center gap-1.5 transition"
            >
              <ChevronLeft className="w-4 h-4" />
              New Issue
            </button>
          )}
        </div>
      </div>

      {/* Interactive Progress Stage Indicator */}
      <StageIndicator stage={stage} onSelectStage={handleSelectStage} />

      {error && (
        <div className="flex items-center gap-2 text-rose-400 text-xs font-mono bg-rose-500/10 border border-rose-500/20 rounded-xl px-4 py-3">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
          <button onClick={() => setError(null)} className="ml-auto text-rose-400/60 hover:text-rose-400">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ─── Stage 1 & Session History: Repo input & Past Sessions ─── */}
      {(stage === "input" || stage === "analyzing") && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Main Input Form */}
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-6 space-y-5">
              <h2 className="text-lg font-mono font-bold text-white">Start New Issue Resolution</h2>
              <p className="text-xs text-[#8ea1b8] font-mono leading-relaxed">
                Paste a public GitHub repository URL. CodeMap will parse the codebase dependency graph, locate the root cause of your issue, propose a fix, and let you iterate interactively before pushing to GitHub.
              </p>

              <form onSubmit={handleAnalyze} className="space-y-4">
                <div className="relative">
                  <Github className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[#526882]" />
                  <input
                    type="url"
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                    placeholder="https://github.com/owner/repository"
                    disabled={stage === "analyzing"}
                    className="w-full pl-12 pr-4 py-3.5 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-sm focus:outline-none focus:border-[#25d5c2] transition"
                  />
                </div>

                <button
                  type="submit"
                  disabled={stage === "analyzing" || !repoUrl.trim()}
                  className="w-full py-3.5 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] disabled:opacity-40 text-[#080d12] font-mono font-semibold text-sm flex items-center justify-center gap-2 transition shadow-lg shadow-[#25d5c2]/10"
                >
                  {stage === "analyzing" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  {stage === "analyzing" ? "Analyzing Codebase..." : "Analyze Repository"}
                </button>
              </form>

              {stage === "analyzing" && (
                <div className="space-y-3 pt-2">
                  {LOADING_STEPS.map((step, i) => (
                    <div key={step} className="flex items-center gap-3 font-mono text-xs">
                      {i === 1 ? (
                        <Loader2 className="w-4 h-4 text-[#25d5c2] animate-spin" />
                      ) : (
                        <div className="w-2 h-2 rounded-full border border-[#526882]" />
                      )}
                      <span className={i === 1 ? "text-[#25d5c2]" : "text-[#526882]"}>{step}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Past Sessions Sidebar */}
          <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-5 space-y-4">
            <h3 className="font-mono text-xs font-bold text-[#8ea1b8] uppercase tracking-wider flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#25d5c2]" />
              My Issue History
            </h3>

            {loadingHistory ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="w-5 h-5 text-[#25d5c2] animate-spin" />
              </div>
            ) : pastSessions.length === 0 ? (
              <p className="font-mono text-xs text-[#526882] py-4">No past issue solver sessions found.</p>
            ) : (
              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                {pastSessions.map((past) => (
                  <button
                    key={past.id}
                    onClick={() => handleResumeSession(past)}
                    className="w-full text-left p-3 rounded-xl bg-white/5 border border-white/5 hover:border-[#25d5c2]/40 transition group space-y-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-semibold text-white truncate max-w-[140px]">
                        {shortUrl(past.github_url)}
                      </span>
                      <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#25d5c2]/10 text-[#25d5c2] uppercase">
                        {past.stage}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-[#8ea1b8] line-clamp-1">
                      {past.issue_number ? `Issue #${past.issue_number}: ` : ""}
                      {past.issue_text || "No description"}
                    </p>
                    <span className="font-mono text-[9px] text-[#526882] block">
                      {new Date(past.updated_at).toLocaleDateString()}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── Stage 2: Issue input ─── */}
      {stage === "issue" && (
        <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-6 space-y-6">
          <div className="flex items-center gap-2 text-xs font-mono text-[#8ea1b8]">
            <Github className="w-4 h-4 text-[#25d5c2]" />
            <span className="text-white">{shortUrl(repoUrl)}</span>
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[10px]">
              Analysis complete
            </span>
          </div>

          <div>
            <h2 className="text-xl font-bold font-mono text-white mb-1">Describe the Issue</h2>
            <p className="text-xs text-[#8ea1b8] font-mono">
              Provide a GitHub issue number or paste free-text problem description.
            </p>
          </div>

          <div className="flex gap-2">
            <button
              onClick={() => setIssueMode("text")}
              className={`px-4 py-2 rounded-xl text-xs font-mono transition ${
                issueMode === "text"
                  ? "bg-[#25d5c2]/20 text-[#25d5c2] border border-[#25d5c2]/40"
                  : "bg-[#080d12] text-[#8ea1b8] border border-[#1a2634]"
              }`}
            >
              Free Text Description
            </button>
            <button
              onClick={() => setIssueMode("number")}
              className={`px-4 py-2 rounded-xl text-xs font-mono transition ${
                issueMode === "number"
                  ? "bg-[#25d5c2]/20 text-[#25d5c2] border border-[#25d5c2]/40"
                  : "bg-[#080d12] text-[#8ea1b8] border border-[#1a2634]"
              }`}
            >
              GitHub Issue Number
            </button>
          </div>

          {issueMode === "text" ? (
            <textarea
              value={issueText}
              onChange={(e) => setIssueText(e.target.value)}
              placeholder="Describe the bug or feature request: what goes wrong, expected behavior, error messages..."
              rows={5}
              className="w-full px-4 py-3 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-sm focus:outline-none focus:border-[#25d5c2] transition resize-none"
            />
          ) : (
            <input
              type="number"
              value={issueNumber}
              onChange={(e) => setIssueNumber(e.target.value)}
              placeholder="e.g. 42"
              className="w-full px-4 py-3 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-sm focus:outline-none focus:border-[#25d5c2] transition"
            />
          )}

          <button
            onClick={handleSubmitIssue}
            disabled={submitting || (issueMode === "text" ? !issueText.trim() : !issueNumber.trim())}
            className="px-6 py-3.5 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] disabled:opacity-40 text-[#080d12] font-mono font-semibold text-sm flex items-center gap-2 transition shadow-lg shadow-[#25d5c2]/10"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            {submitting ? "Searching Graph & RAG..." : "Locate & Explain Root Cause"}
          </button>
        </div>
      )}

      {/* ─── Stage 3: Locate Result & Locate Chat Box ─── */}
      {stage === "locate_result" && analysis && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Left Column: Root Cause & Implicated Modules */}
          <div className={showLocateChat ? "lg:col-span-2 space-y-6" : "lg:col-span-3 space-y-6"}>
            <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-6 space-y-5">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold font-mono text-white flex items-center gap-2">
                  <FileCode2 className="w-5 h-5 text-[#25d5c2]" />
                  Implicated Modules & Root Cause Analysis
                </h2>
                <button
                  onClick={() => setShowLocateChat((prev) => !prev)}
                  className="px-3 py-1.5 rounded-xl border border-[#1a2634] text-[#25d5c2] hover:bg-[#25d5c2]/10 font-mono text-xs flex items-center gap-1.5 transition"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  {showLocateChat ? "Hide Chat Panel" : `Open Chat (${locateMessages.length})`}
                </button>
              </div>

              {/* Implicated File Badges */}
              {analysis.implicated_files && analysis.implicated_files.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {analysis.implicated_files.map((f, i) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#080d12] border border-[#1a2634] text-xs font-mono text-[#25d5c2]"
                    >
                      <FileCode2 className="w-3.5 h-3.5" />
                      {f.filepath}
                      <span className="text-[#8ea1b8]">L{f.start_line}-{f.end_line}</span>
                    </span>
                  ))}
                </div>
              )}

              {/* Explanation Block */}
              <div className="bg-[#080d12] border border-[#1a2634] rounded-xl p-5 font-mono text-xs leading-relaxed text-[#dce8f5] whitespace-pre-wrap">
                {analysis.explanation}
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  onClick={handleConfirmLocation}
                  className="px-6 py-3 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] text-[#080d12] font-mono font-semibold text-xs flex items-center gap-2 transition"
                >
                  <Check className="w-4 h-4" />
                  Looks right — Generate Proposed Fix
                </button>
              </div>
            </div>
          </div>

          {/* Right Column: Locate Chat Box */}
          {showLocateChat && (
            <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl flex flex-col h-[520px] overflow-hidden">
              <div className="px-5 py-3 border-b border-[#1a2634] bg-[#080d12] flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-[#25d5c2]" />
                <span className="font-mono text-xs font-bold text-white">Locate Analysis Chat</span>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3 font-mono text-xs">
                {locateMessages.length === 0 ? (
                  <p className="text-[#526882] text-center my-auto">
                    Ask questions about the root cause or specify additional files to inspect.
                  </p>
                ) : (
                  locateMessages.map((msg) => (
                    <div key={msg.id} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                      <div
                        className={`max-w-[85%] rounded-xl p-3 ${
                          msg.role === "user"
                            ? "bg-[#25d5c2]/15 border border-[#25d5c2]/30 text-white"
                            : "bg-[#080d12] border border-[#1a2634] text-[#8ea1b8]"
                        }`}
                      >
                        <p className="whitespace-pre-wrap">{msg.content}</p>
                      </div>
                    </div>
                  ))
                )}
                {sendingLocateChat && (
                  <div className="flex items-center gap-2 text-[#25d5c2]">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Refining issue analysis...
                  </div>
                )}
              </div>

              <form onSubmit={handleSendLocateChat} className="p-3 border-t border-[#1a2634] bg-[#080d12] flex gap-2">
                <input
                  type="text"
                  value={locateChatInput}
                  onChange={(e) => setLocateChatInput(e.target.value)}
                  placeholder="Ask about this location or point to other files..."
                  disabled={sendingLocateChat}
                  className="flex-1 px-3.5 py-2.5 rounded-xl bg-[#0c1319] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-xs focus:outline-none focus:border-[#25d5c2]"
                />
                <button
                  type="submit"
                  disabled={sendingLocateChat || !locateChatInput.trim()}
                  className="px-4 py-2.5 rounded-xl bg-[#25d5c2] text-[#080d12] font-mono text-xs font-semibold"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>
          )}
        </div>
      )}

      {/* ─── Stage 4: Proposed Fix & Interactive Chat ─── */}
      {(stage === "proposing" || stage === "fix_result") && (
        <div className="space-y-6">
          {stage === "proposing" ? (
            <div className="flex flex-col items-center justify-center py-20 gap-4 bg-[#0c1319] border border-[#1a2634] rounded-2xl">
              <Loader2 className="w-8 h-8 text-[#25d5c2] animate-spin" />
              <p className="font-mono text-xs text-[#8ea1b8]">Generating patch diff with Groq AI model...</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              {/* Left Column: Diff & Reasoning */}
              <div className={showFixChat ? "space-y-6" : "lg:col-span-2 space-y-6"}>
                <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl overflow-hidden">
                  <div className="px-5 py-3 border-b border-[#1a2634] bg-[#080d12] flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                      <Wrench className="w-4 h-4 text-[#25d5c2]" />
                      Proposed Unified Patch
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setShowFixChat((prev) => !prev)}
                        className="px-3 py-1.5 rounded-xl border border-[#1a2634] text-[#25d5c2] hover:bg-[#25d5c2]/10 font-mono text-xs flex items-center gap-1.5 transition"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        {showFixChat ? "Hide Chat" : `Feedback Chat (${fixMessages.length})`}
                      </button>
                      <button
                        onClick={handleApproveFix}
                        className="px-4 py-2 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] text-[#080d12] font-mono text-xs font-semibold flex items-center gap-1.5 transition"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Approve Fix
                      </button>
                    </div>
                  </div>

                  <pre className="p-4 overflow-x-auto text-xs font-mono leading-relaxed bg-[#060a0e] text-[#dce8f5] max-h-[450px]">
                    {diff.split("\n").map((line, i) => {
                      let color = "text-[#8ea1b8]";
                      let bg = "";
                      if (line.startsWith("+") && !line.startsWith("+++")) {
                        color = "text-emerald-400 font-semibold";
                        bg = "bg-emerald-500/10";
                      } else if (line.startsWith("-") && !line.startsWith("---")) {
                        color = "text-rose-400 font-semibold";
                        bg = "bg-rose-500/10";
                      } else if (line.startsWith("@@")) {
                        color = "text-[#25d5c2]";
                      }
                      return (
                        <div key={i} className={`${color} ${bg} px-2 py-0.5 rounded-sm`}>
                          {line || " "}
                        </div>
                      );
                    })}
                  </pre>
                </div>

                {reasoning && (
                  <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-5 font-mono text-xs text-[#8ea1b8] leading-relaxed">
                    <h4 className="font-bold text-white uppercase text-[10px] tracking-wider mb-2">Patch Rationale</h4>
                    {reasoning}
                  </div>
                )}
              </div>

              {/* Right Column: Feedback Chat Thread */}
              {showFixChat && (
                <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl flex flex-col h-[600px] overflow-hidden">
                  <div className="px-5 py-3 border-b border-[#1a2634] bg-[#080d12] flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-[#25d5c2]" />
                    <span className="font-mono text-xs font-bold text-white">Fix Feedback Chat</span>
                  </div>

                  {/* Messages Thread */}
                  <div className="flex-1 overflow-y-auto p-4 space-y-4 font-mono text-xs">
                    {fixMessages.length === 0 ? (
                      <div className="flex flex-col items-center justify-center h-full text-center text-[#526882] space-y-2">
                        <MessageSquare className="w-8 h-8 text-[#25d5c2]/40" />
                        <p>Type feedback below to request changes or ask questions about this patch.</p>
                      </div>
                    ) : (
                      fixMessages.map((msg) => {
                        const isUser = msg.role === "user";
                        return (
                          <div key={msg.id} className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
                            <div
                              className={`max-w-[85%] rounded-xl p-3.5 ${
                                isUser
                                  ? "bg-[#25d5c2]/15 border border-[#25d5c2]/30 text-white"
                                  : "bg-[#080d12] border border-[#1a2634] text-[#8ea1b8]"
                              }`}
                            >
                              <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                              {msg.diff_snapshot && (
                                <div className="mt-2 text-[10px] text-[#25d5c2] font-semibold border-t border-[#1a2634] pt-1">
                                  ✓ Updated diff generated
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                    {sendingChat && (
                      <div className="flex items-center gap-2 text-[#25d5c2] font-mono text-xs">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Generating revised fix...
                      </div>
                    )}
                    <div ref={chatEndRef} />
                  </div>

                  {/* Input form */}
                  <form onSubmit={handleSendFixChat} className="p-3 border-t border-[#1a2634] bg-[#080d12] flex gap-2">
                    <input
                      type="text"
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder="Request changes (e.g. use variable X, handle edge case Y)..."
                      disabled={sendingChat}
                      className="flex-1 px-4 py-2.5 rounded-xl bg-[#0c1319] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-xs focus:outline-none focus:border-[#25d5c2] transition"
                    />
                    <button
                      type="submit"
                      disabled={sendingChat || !chatInput.trim()}
                      className="px-4 py-2.5 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] disabled:opacity-40 text-[#080d12] font-semibold transition"
                    >
                      <Send className="w-4 h-4" />
                    </button>
                  </form>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ─── Stage 5a: Fork & Push ─── */}
      {(stage === "forking" || stage === "fork_result") && (
        <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-6 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold font-mono text-white flex items-center gap-2">
              <GitBranch className="w-5 h-5 text-[#25d5c2]" />
              Apply Fix to Fork
            </h2>
            {githubUser ? (
              <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs font-mono">
                <ShieldCheck className="w-3.5 h-3.5" />
                Authenticated as @{githubUser}
              </span>
            ) : (
              <span className="text-xs font-mono text-[#8ea1b8]">
                GitHub token configured via Auth / Settings
              </span>
            )}
          </div>

          {stage === "forking" && (
            <div className="flex flex-col items-center justify-center py-12 gap-3">
              <Loader2 className="w-8 h-8 text-[#25d5c2] animate-spin" />
              <p className="font-mono text-xs text-[#8ea1b8]">Forking repository & committing patch files...</p>
            </div>
          )}

          {!forkResult && stage === "fork_result" && (
            <div className="space-y-4">
              <p className="font-mono text-xs text-[#8ea1b8]">
                Ready to fork the repository and push your approved patch.
              </p>
              <button
                onClick={() => handleApplyToFork()}
                className="px-6 py-3.5 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] text-[#080d12] font-mono font-semibold text-xs flex items-center gap-2 transition shadow-lg shadow-[#25d5c2]/10"
              >
                <GitBranch className="w-4 h-4" />
                Fork & Push Approved Patch
              </button>
            </div>
          )}

          {forkResult && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 font-mono text-xs flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <Check className="w-4 h-4" />
                  Patch committed to branch: <strong>{forkResult.branch_name}</strong>
                </span>
                <a
                  href={forkResult.branch_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:underline text-[#25d5c2]"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  View Branch
                </a>
              </div>

              <button
                onClick={handleOpenPR}
                className="px-6 py-3.5 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] text-[#080d12] font-mono font-semibold text-xs flex items-center gap-2 transition shadow-lg shadow-[#25d5c2]/10"
              >
                <GitPullRequest className="w-4 h-4" />
                Open Pull Request on Upstream Repo
              </button>
            </div>
          )}
        </div>
      )}

      {/* ─── Stage 5b: PR Result & Post-PR Activity ─── */}
      {(stage === "opening_pr" || stage === "pr_result") && (
        <div className="space-y-6">
          {stage === "opening_pr" ? (
            <div className="flex flex-col items-center justify-center py-20 gap-4 bg-[#0c1319] border border-[#1a2634] rounded-2xl">
              <Loader2 className="w-8 h-8 text-[#25d5c2] animate-spin" />
              <p className="font-mono text-xs text-[#8ea1b8]">Opening Pull Request on GitHub...</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
              {/* Left Column: PR Status & Comments */}
              <div className={showPostPRChat ? "lg:col-span-2 space-y-6" : "lg:col-span-3 space-y-6"}>
                <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xl font-bold font-mono text-white flex items-center gap-2">
                      <GitPullRequest className="w-5 h-5 text-[#25d5c2]" />
                      Pull Request #{prResult?.pr_number}
                    </h2>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setShowPostPRChat((prev) => !prev)}
                        className="px-3 py-1.5 rounded-xl border border-[#1a2634] text-[#25d5c2] hover:bg-[#25d5c2]/10 font-mono text-xs flex items-center gap-1.5 transition"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        {showPostPRChat ? "Hide Chat" : `Revision Chat (${postPRMessages.length})`}
                      </button>
                      <button
                        onClick={() => sessionId && githubToken && fetchPRActivity(sessionId, githubToken)}
                        className="p-2 rounded-xl border border-[#1a2634] text-[#8ea1b8] hover:text-white transition"
                        title="Refresh PR Status"
                      >
                        <RefreshCw className={`w-4 h-4 ${loadingPRDetails ? "animate-spin text-[#25d5c2]" : ""}`} />
                      </button>
                      {prResult?.pr_url && (
                        <a
                          href={prResult.pr_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 rounded-xl bg-[#25d5c2]/15 border border-[#25d5c2]/30 text-[#25d5c2] font-mono text-xs font-semibold flex items-center gap-1.5 hover:bg-[#25d5c2]/25 transition"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          View on GitHub
                        </a>
                      )}
                    </div>
                  </div>

                  {/* PR Badges & Checks */}
                  {prDetails && (
                    <div className="flex flex-wrap items-center gap-3 pt-2 font-mono text-xs">
                      <span className="px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 font-semibold uppercase">
                        State: {prDetails.prInfo?.state || "Open"}
                      </span>
                      <span className="px-3 py-1 rounded-full bg-sky-500/15 border border-sky-500/30 text-sky-400 font-semibold">
                        CI Checks: {prDetails.checksStatus.status} ({prDetails.checksStatus.passed}/{prDetails.checksStatus.total} passed)
                      </span>
                    </div>
                  )}
                </div>

                {/* PR Review Comments Activity Feed */}
                <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-6 space-y-4">
                  <h3 className="font-mono text-sm font-bold text-white flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-[#25d5c2]" />
                    GitHub PR Comments & Activity
                  </h3>

                  {!prDetails || prDetails.comments.length === 0 ? (
                    <p className="font-mono text-xs text-[#526882] py-4">No reviewer comments on GitHub yet.</p>
                  ) : (
                    <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1 font-mono text-xs">
                      {prDetails.comments.map((c) => (
                        <div key={c.id} className="p-3.5 rounded-xl bg-[#080d12] border border-[#1a2634] space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-bold text-[#25d5c2]">@{c.user}</span>
                            <span className="text-[#526882]">{new Date(c.created_at).toLocaleTimeString()}</span>
                          </div>
                          <p className="text-[#dce8f5] whitespace-pre-wrap">{c.body}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: Post-PR Revision Chat */}
              {showPostPRChat && (
                <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl flex flex-col h-[550px] overflow-hidden">
                <div className="px-5 py-3 border-b border-[#1a2634] bg-[#080d12] flex items-center gap-2">
                  <Wrench className="w-4 h-4 text-[#25d5c2]" />
                  <span className="font-mono text-xs font-bold text-white">Post-PR Revision Chat</span>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-3 font-mono text-xs">
                  {postPRMessages.length === 0 ? (
                    <p className="text-[#526882] text-center my-auto">
                      Respond to reviewer requests or post updates directly to the PR branch.
                    </p>
                  ) : (
                    postPRMessages.map((msg) => {
                      const isUser = msg.role === "user";
                      return (
                        <div key={msg.id} className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
                          <div
                            className={`max-w-[85%] rounded-xl p-3 ${
                              isUser
                                ? "bg-[#25d5c2]/15 border border-[#25d5c2]/30 text-white"
                                : "bg-[#080d12] border border-[#1a2634] text-[#8ea1b8]"
                            }`}
                          >
                            <p className="whitespace-pre-wrap">{msg.content}</p>
                          </div>
                        </div>
                      );
                    })
                  )}
                  {sendingPostPR && (
                    <div className="flex items-center gap-2 text-[#25d5c2]">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Pushing revision to PR branch...
                    </div>
                  )}
                </div>

                <form onSubmit={handleSendPostPRChat} className="p-3 border-t border-[#1a2634] bg-[#080d12] space-y-2">
                  <input
                    type="text"
                    value={postPRInput}
                    onChange={(e) => setPostPRInput(e.target.value)}
                    placeholder="Maintainer feedback (e.g. update comment, fix type error)..."
                    disabled={sendingPostPR}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#0c1319] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-xs focus:outline-none focus:border-[#25d5c2]"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => handlePostCommentToGitHub(postPRInput)}
                      disabled={!postPRInput.trim()}
                      className="px-3 py-1.5 rounded-xl border border-[#1a2634] hover:bg-white/5 text-[#8ea1b8] font-mono text-[11px]"
                    >
                      Comment on PR
                    </button>
                    <button
                      type="submit"
                      disabled={sendingPostPR || !postPRInput.trim()}
                      className="px-4 py-1.5 rounded-xl bg-[#25d5c2] text-[#080d12] font-mono text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Push Revision
                    </button>
                  </div>
                </form>
              </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Interactive Stage progress indicator ──────────────────────────────────
function StageIndicator({ stage, onSelectStage }: { stage: Stage; onSelectStage?: (key: string) => void }) {
  const stages = [
    { label: "Repo", key: "repo" },
    { label: "Issue", key: "issue" },
    { label: "Locate", key: "locate" },
    { label: "Fix", key: "fix" },
    { label: "Fork", key: "fork" },
    { label: "PR", key: "pr" },
  ];

  const stageMap: Record<Stage, number> = {
    input: 0,
    analyzing: 0,
    issue: 1,
    locating: 2,
    locate_result: 2,
    proposing: 3,
    fix_result: 3,
    forking: 4,
    fork_result: 4,
    opening_pr: 5,
    pr_result: 5,
  };

  const currentIdx = stageMap[stage] ?? 0;

  return (
    <div className="flex items-center gap-2 flex-wrap">
      {stages.map((s, i) => (
        <div key={s.key} className="flex items-center gap-2">
          <button
            onClick={() => onSelectStage?.(s.key)}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-mono transition cursor-pointer hover:border-[#25d5c2] ${
              i < currentIdx
                ? "bg-[#25d5c2]/15 text-[#25d5c2] border border-[#25d5c2]/30"
                : i === currentIdx
                ? "bg-[#25d5c2]/20 text-[#25d5c2] border border-[#25d5c2]/50 font-bold"
                : "bg-[#0c1319] text-[#526882] border border-[#1a2634]"
            }`}
          >
            {i < currentIdx && <Check className="w-3 h-3 text-[#25d5c2]" />}
            {i === currentIdx && <Loader2 className="w-3 h-3 animate-spin text-[#25d5c2]" />}
            {s.label}
          </button>
          {i < stages.length - 1 && (
            <div className={`w-4 h-px ${i < currentIdx ? "bg-[#25d5c2]/30" : "bg-[#1a2634]"}`} />
          )}
        </div>
      ))}
    </div>
  );
}
