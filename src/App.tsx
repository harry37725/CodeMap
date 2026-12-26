import { useEffect, useState, useCallback, useRef } from "react";
import {
  Github,
  Search,
  Loader2,
  ArrowUpDown,
  ArrowDown,
  ArrowUp,
  ArrowRight,
  Lock,
  FileCode2,
  Network,
  AlertCircle,
  Clock,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  Send,
  BookOpen,
  MessageSquare,
  Table2,
  Sparkles,
  Wrench,
  LogOut,
  LockKeyhole,
} from "lucide-react";
import {
  analyzeRepo,
  buildGraph,
  chunkFiles,
  embedChunks,
  fetchFiles,
  fetchRepo,
  fetchHistory,
  fetchOnboardingDoc,
  generateOnboarding,
  askChat,
  type Repo,
  type FileRow,
  type ChatSource,
} from "@/lib/supabase";
import GraphTab from "@/components/GraphTab";
import IssueSolverView from "@/components/IssueSolverView";
import { useAuth } from "@/lib/auth";

type SortKey = "centrality_score" | "filepath" | "in_degree" | "out_degree";
type SortDir = "asc" | "desc";
type Tab = "files" | "onboarding" | "chat" | "graph";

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

function StatusBadge({ status }: { status: Repo["status"] }) {
  const map: Record<Repo["status"], string> = {
    pending: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    processing: "bg-sky-500/15 text-sky-400 border-sky-500/30",
    complete: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    failed: "bg-rose-500/15 text-rose-400 border-rose-500/30",
  };
  return (
    <span className={`text-xs px-2 py-0.5 rounded border ${map[status]} font-mono`}>{status}</span>
  );
}

export default function App() {
  const { user, loading: authLoading, error: authError, signOut } = useAuth();
  const [route, setRoute] = useState<
    { name: "home" } | { name: "loading"; repoId: string; url: string } | { name: "results"; repoId: string } | { name: "solver" }
  >({ name: "home" });

  useEffect(() => {
    const handle = () => {
      const hash = window.location.hash.slice(1);
      if (hash.startsWith("/repo/")) {
        const id = hash.slice("/repo/".length);
        if (id) setRoute({ name: "results", repoId: id });
        else setRoute({ name: "home" });
      } else if (hash.startsWith("/solve")) {
        setRoute({ name: "solver" });
      } else {
        setRoute({ name: "home" });
      }
    };
    handle();
    window.addEventListener("hashchange", handle);
    return () => window.removeEventListener("hashchange", handle);
  }, []);

  const goToResults = useCallback((repoId: string) => {
    window.location.hash = `/repo/${repoId}`;
    setRoute({ name: "results", repoId });
  }, []);

  const goHome = useCallback(() => {
    window.location.hash = "";
    setRoute({ name: "home" });
  }, []);

  const goSolve = useCallback(() => {
    window.location.hash = "/solve";
    setRoute({ name: "solver" });
  }, []);

  if (authLoading) {
    return <div className="auth-loading"><Loader2 className="animate-spin" />Loading your workspace...</div>;
  }
  if (!user) return <AuthView sessionError={authError} />;

  if (route.name === "loading") {
    return <LoadingView repoId={route.repoId} url={route.url} onDone={goToResults} onHome={goHome} />;
  }
  if (route.name === "results") {
    return <ResultsView repoId={route.repoId} onHome={goHome} />;
  }
  if (route.name === "solver") {
    return <IssueSolverView onHome={goHome} onOpenRepo={goToResults} />;
  }
  return <LandingView user={user} onSignOut={signOut} onAnalyze={(url, repoId) => setRoute({ name: "loading", repoId: repoId ?? "", url })} onOpen={goToResults} onSolve={goSolve} />;
}

function AuthView({ sessionError }: { sessionError: string | null }) {
  const { signIn, signUp } = useAuth();
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "sign-in") {
        await signIn(email.trim(), password);
      } else {
        const needsConfirmation = await signUp(email.trim(), password);
        if (needsConfirmation) {
          setNotice("Check your email to confirm your account, then sign in.");
          setMode("sign-in");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't authenticate your account.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <section className="auth-card">
        <a className="auth-brand" href="/" aria-label="CodeMap home">
          <img src="/icon-192.png" alt="" />
          <span>CodeMap</span>
        </a>
        <div className="auth-intro">
          <div className="auth-symbol"><LockKeyhole /></div>
          <p className="auth-eyebrow">YOUR CODEBASE, IN FOCUS</p>
          <h1>{mode === "sign-in" ? "Welcome back." : "Create your account."}</h1>
          <p>Sign in to explore your repositories and keep your analysis history in one place.</p>
        </div>
        <form className="auth-form" onSubmit={submit}>
          <label htmlFor="auth-email">Email</label>
          <input id="auth-email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
          <label htmlFor="auth-password">Password</label>
          <input id="auth-password" type="password" autoComplete={mode === "sign-in" ? "current-password" : "new-password"} minLength={6} required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 6 characters" />
          {sessionError && <p className="auth-error" role="status">{sessionError}</p>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          {notice && <p className="auth-notice" role="status">{notice}</p>}
          <button type="submit" className="auth-submit" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {busy ? "Please wait..." : mode === "sign-in" ? "Sign in" : "Create account"}
          </button>
        </form>
        <p className="auth-switch">
          {mode === "sign-in" ? "New to CodeMap?" : "Already have an account?"}{" "}
          <button type="button" onClick={() => { setMode(mode === "sign-in" ? "sign-up" : "sign-in"); setError(null); setNotice(null); }}>
            {mode === "sign-in" ? "Create an account" : "Sign in"}
          </button>
        </p>
        <p className="auth-privacy">Your repository history is private to your account.</p>
      </section>
    </main>
  );
}

function LandingView({
  user,
  onSignOut,
  onAnalyze,
  onOpen,
  onSolve,
}: {
  user: { id: string; email: string };
  onSignOut: () => Promise<void>;
  onAnalyze: (url: string, repoId?: string) => void;
  onOpen: (repoId: string) => void;
  onSolve: () => void;
}) {
  const [url, setUrl] = useState("");
  const [history, setHistory] = useState<Repo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const h = await fetchHistory(user.id);
      setHistory(h);
      setHistoryError(null);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "Couldn't load your history.");
    }
  }, [user.id]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleSignOut = async () => {
    try {
      await onSignOut();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't sign out.");
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setError(null);
    setLoading(true);
    try {
      const result = await analyzeRepo(url.trim());
      onAnalyze(url.trim(), result.repo_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start analysis");
      setLoading(false);
    }
  };

  return (
    <div className="codemap-app-shell">
      <aside className="codemap-sidebar">
        <div className="codemap-brand"><img src="/icon-192.png" alt="" /><span>CodeMap</span><small>CODERASE DASHBOARD</small></div>
        <div className="codemap-rail-nav"><button className="codemap-rail-button active" title="Codebase analysis"><FileCode2 /></button><button onClick={onSolve} className="codemap-rail-button" title="Solve an issue"><Network /></button></div>
        <div className="codemap-history-head"><Clock className="w-4 h-4" /> YOUR HISTORY</div>
        <div className="codemap-history-list">
          {historyError ? <p className="codemap-history-empty">{historyError}</p> : history.length === 0 ? <p className="codemap-history-empty">Your recent analyses will appear here.</p> : history.map((repo) => (
            <button key={repo.id} onClick={() => onOpen(repo.id)} className="codemap-history-card"><strong><FileCode2 /> {shortUrl(repo.github_url)}</strong><span>Repository analysis</span><em>{repo.status}</em></button>
          ))}
        </div>
        <div className="codemap-sidebar-footer"><button onClick={onSolve} className="codemap-sidebar-action"><Wrench /> Solve an issue</button></div>
      </aside>
      <main className="codemap-workspace">
        <header className="codemap-topbar"><div className="codemap-breadcrumb"><span>WORKSPACE</span><strong>Overview</strong></div><div className="codemap-profile"><span className="codemap-profile-email">{user.email}</span><button className="codemap-sidebar-action codemap-signout" onClick={() => void handleSignOut()}><LogOut /> Sign out</button><span className="codemap-account">{user.email.slice(0, 1).toUpperCase()}</span></div></header>
        <div className="codemap-content"><div className="codemap-home-grid">
          <section className="codemap-home-card"><Network /><h1>CODEBASE ANALYSIS</h1><p>Analyze a new repository to build a comprehensive dependency graph and explore the codebase through chat and semantic search.</p><form onSubmit={submit} className="w-full"><input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/owner/repository" disabled={loading} className="codemap-home-input" /><button type="submit" disabled={loading || !url.trim()} className="codemap-primary-button">{loading ? "Starting Analysis..." : "Start Repo Analysis"}</button></form></section>
          <section className="codemap-home-card"><Wrench /><h1>ISSUE SOLVER</h1><p>Solve existing GitHub issues or bug descriptions. Walks through Location, Fix, Fork, and PR with human approval at every step.</p><button onClick={onSolve} className="codemap-primary-button">Solve an Issue</button></section>
        </div>{error && <div className="mt-5 flex items-center justify-center gap-2 text-rose-600 text-sm"><AlertCircle className="w-4 h-4" />{error}</div>}</div>
      </main>
    </div>
  );
}

function LoadingView({ repoId, url, onDone, onHome }: { repoId: string; url: string; onDone: (id: string) => void; onHome: () => void }) {
  const [stepIdx, setStepIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        setStepIdx(0);
        let repo: Repo | null = null;
        for (let i = 0; i < 120; i++) {
          repo = await fetchRepo(repoId);
          if (cancelled) return;
          if (repo?.status === "complete") break;
          if (repo?.status === "failed") throw new Error("Analysis failed");
          await new Promise((r) => setTimeout(r, 1000));
        }
        if (!repo || repo.status !== "complete") throw new Error("Analysis timed out");

        setStepIdx(1);
        await new Promise((r) => setTimeout(r, 400));

        setStepIdx(2);
        await buildGraph(repoId);

        setStepIdx(3);
        await chunkFiles(repoId);
        await embedChunks(repoId);

        if (cancelled) return;
        await new Promise((r) => setTimeout(r, 300));
        onDone(repoId);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Analysis failed");
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [repoId, onDone]);

  return (
    <div className="min-h-screen bg-[#f5f5f7] text-[#1d1d1f] flex flex-col">
      <header className="border-b border-[#d8dce3]">
        <div className="max-w-5xl mx-auto px-6 py-5 flex items-center gap-2.5">
          <img src="/icon-192.png" alt="" className="w-6 h-6 object-contain" />
          <span className="font-mono text-lg font-semibold tracking-tight text-[#263b59]">CodeMap</span>
        </div>
      </header>
      <main className="flex-1 flex flex-col items-center justify-center px-6">
        <div className="w-full max-w-md">
          <p className="text-center font-mono text-sm text-[#637895] mb-8 truncate">{shortUrl(url)}</p>
          <div className="space-y-4">
            {LOADING_STEPS.map((step, i) => {
              const state = i < stepIdx ? "done" : i === stepIdx ? "active" : "pending";
              return (
                <div key={step} className="flex items-center gap-3">
                  <div className="w-6 h-6 flex items-center justify-center shrink-0">
                    {state === "done" ? (
                      <div className="w-2.5 h-2.5 rounded-full bg-[#25d5c2]" />
                    ) : state === "active" ? (
                      <Loader2 className="w-5 h-5 text-[#6c3478] animate-spin" />
                    ) : (
                      <div className="w-2.5 h-2.5 rounded-full border border-[#9aaabd]" />
                    )}
                  </div>
                  <span
                    className={`font-mono text-sm ${
                      state === "active" ? "text-[#6c3478]" : state === "done" ? "text-[#7890aa]" : "text-[#8ea1b8]"
                    }`}
                  >
                    {step}
                  </span>
                </div>
              );
            })}
          </div>
          {error && (
            <div className="mt-8 text-center">
              <div className="flex items-center justify-center gap-2 text-rose-400 text-sm mb-4">
                <AlertCircle className="w-4 h-4" />
                <span className="font-mono">{error}</span>
              </div>
              <button onClick={onHome} className="text-[#6c3478] hover:text-[#6c3478] text-sm font-mono">
                Back to home
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function ResultsView({ repoId, onHome }: { repoId: string; onHome: () => void }) {
  const [tab, setTab] = useState<Tab>("files");
  const [repo, setRepo] = useState<Repo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const r = await fetchRepo(repoId);
        if (cancelled) return;
        setRepo(r);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load repo");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [repoId]);

  return (
    <div className="min-h-screen bg-[#f5f5f7] text-[#1d1d1f] flex flex-col">
      <header className="border-b border-[#d8dce3]">
        <div className="max-w-6xl mx-auto px-6 py-5 flex items-center gap-2.5">
          <img src="/icon-192.png" alt="" className="w-6 h-6 object-contain" />
          <span className="font-mono text-lg font-semibold tracking-tight text-[#263b59]">CodeMap</span>
          <button onClick={onHome} className="ml-auto flex items-center gap-1.5 text-sm text-[#637895] hover:text-[#6c3478] transition font-mono">
            <ChevronLeft className="w-4 h-4" />
            New analysis
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl mx-auto w-full px-6 py-8">
        {loading ? (
          <div className="flex items-center justify-center py-32">
            <Loader2 className="w-6 h-6 text-[#6c3478] animate-spin" />
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center py-32 gap-3">
            <AlertCircle className="w-6 h-6 text-rose-400" />
            <p className="font-mono text-sm text-rose-400">{error}</p>
            <button onClick={onHome} className="text-[#6c3478] hover:text-[#6c3478] text-sm font-mono mt-2">
              Back to home
            </button>
          </div>
        ) : (
          <>
            <div className="mb-6">
              <div className="flex items-center gap-2 text-[#637895] text-sm mb-1.5">
                <Github className="w-4 h-4" />
                <span className="font-mono">{repo ? shortUrl(repo.github_url) : ""}</span>
                {repo && <StatusBadge status={repo.status} />}
              </div>
            </div>

            <div className="flex items-center gap-1 mb-6 border-b border-[#d8dce3]">
              <TabButton active={tab === "files"} onClick={() => setTab("files")} icon={<Table2 className="w-4 h-4" />} label="Files" />
              <TabButton active={tab === "onboarding"} onClick={() => setTab("onboarding")} icon={<BookOpen className="w-4 h-4" />} label="Onboarding Doc" />
              <TabButton active={tab === "chat"} onClick={() => setTab("chat")} icon={<MessageSquare className="w-4 h-4" />} label="Chat" />
              <TabButton active={tab === "graph"} onClick={() => setTab("graph")} icon={<Network className="w-4 h-4" />} label="Graph" />
            </div>

            {tab === "files" && <FilesTab repoId={repoId} />}
            {tab === "onboarding" && <OnboardingTab repoId={repoId} />}
            {tab === "chat" && <ChatTab repoId={repoId} />}
            {tab === "graph" && <GraphTab repoId={repoId} />}
          </>
        )}
      </main>
    </div>
  );
}

function TabButton({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-2 px-4 py-2.5 text-sm font-mono transition border-b-2 -mb-px ${
        active
          ? "text-[#6c3478] border-[#6c3478]"
          : "text-[#637895] border-transparent hover:text-[#263b59]"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function FilesTab({ repoId }: { repoId: string }) {
  const [files, setFiles] = useState<FileRow[]>([]);
  const [sortKey, setSortKey] = useState<SortKey>("centrality_score");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const f = await fetchFiles(repoId);
        if (cancelled) return;
        setFiles(f);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load files");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [repoId]);

  const sorted = [...files].sort((a, b) => {
    let cmp = 0;
    if (sortKey === "filepath") cmp = a.filepath.localeCompare(b.filepath);
    else cmp = (a[sortKey] as number) - (b[sortKey] as number);
    return sortDir === "asc" ? cmp : -cmp;
  });

  const maxScore = Math.max(...files.map((f) => f.centrality_score), 0.0001);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "filepath" ? "asc" : "desc");
    }
  };

  const sortIcon = (key: SortKey) => {
    if (key !== sortKey) return <ArrowUpDown className="w-3.5 h-3.5 text-[#8ea1b8]" />;
    return sortDir === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-[#6c3478]" /> : <ArrowDown className="w-3.5 h-3.5 text-[#6c3478]" />;
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="w-6 h-6 text-[#6c3478] animate-spin" />
      </div>
    );
  }
  if (error) {
    return <p className="font-mono text-sm text-rose-400 text-center py-16">{error}</p>;
  }

  if (files.length === 0) {
    return <div className="text-center py-32 text-[#7890aa] font-mono text-sm">No supported source files found in this repository.</div>;
  }

  return (
    <div className="rounded-xl border border-[#d8dce3] overflow-hidden bg-[#f5f5f6]">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-[#d8dce3] bg-[#f8f8f9]">
              <th className="text-left">
                <button onClick={() => toggleSort("filepath")} className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-[#637895] hover:text-[#6c3478] transition">
                  File Path {sortIcon("filepath")}
                </button>
              </th>
              <th className="text-right">
                <button onClick={() => toggleSort("centrality_score")} className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-[#637895] hover:text-[#6c3478] transition ml-auto">
                  Centrality {sortIcon("centrality_score")}
                </button>
              </th>
              <th className="text-right">
                <button onClick={() => toggleSort("in_degree")} className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-[#637895] hover:text-[#6c3478] transition ml-auto">
                  Files Depending On This {sortIcon("in_degree")}
                </button>
              </th>
              <th className="text-right">
                <button onClick={() => toggleSort("out_degree")} className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-[#637895] hover:text-[#6c3478] transition ml-auto">
                  Files This Depends On {sortIcon("out_degree")}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((f) => (
              <tr key={f.id} className="border-b border-[#d8dce3] last:border-0 hover:bg-[#131a1c] transition">
                <td className="px-4 py-3 font-mono text-sm text-[#263b59]">
                  <div className="flex items-center gap-2.5">
                    <FileCode2 className="w-4 h-4 text-[#8ea1b8] shrink-0" />
                    <span className="truncate">{f.filepath}</span>
                  </div>
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="flex items-center justify-end gap-2">
                    <div className="w-16 h-1.5 rounded-full bg-white/5 overflow-hidden">
                      <div className="h-full bg-[#25d5c2] rounded-full" style={{ width: `${(f.centrality_score / maxScore) * 100}%` }} />
                    </div>
                    <span className="font-mono text-sm text-[#6c3478] w-16 text-right">{f.centrality_score.toFixed(4)}</span>
                  </div>
                </td>
                <td className="px-4 py-3 text-right font-mono text-sm text-[#496684]">{f.in_degree}</td>
                <td className="px-4 py-3 text-right font-mono text-sm text-[#496684]">{f.out_degree}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function OnboardingTab({ repoId }: { repoId: string }) {
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDoc = useCallback(async () => {
    try {
      const doc = await fetchOnboardingDoc(repoId);
      setContent(doc);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load doc");
    } finally {
      setLoading(false);
    }
  }, [repoId]);

  useEffect(() => {
    loadDoc();
  }, [loadDoc]);

  const handleGenerate = async () => {
    setError(null);
    setGenerating(true);
    try {
      await generateOnboarding(repoId);
      const doc = await fetchOnboardingDoc(repoId);
      setContent(doc);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate doc");
    } finally {
      setGenerating(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="w-6 h-6 text-[#6c3478] animate-spin" />
      </div>
    );
  }

  if (!content && !generating) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-5">
        <BookOpen className="w-10 h-10 text-[#8ea1b8]" />
        <p className="text-[#637895] text-sm max-w-md text-center">
          No onboarding document has been generated yet. Generate one from the top 15 most central files.
        </p>
        {error && <p className="font-mono text-xs text-rose-400">{error}</p>}
        <button
          onClick={handleGenerate}
          className="px-5 py-2.5 rounded-lg bg-[#607ba7] hover:bg-[#526d99] text-[#263b59] font-semibold text-sm flex items-center gap-2 transition"
        >
          <Sparkles className="w-4 h-4" />
          Generate
        </button>
      </div>
    );
  }

  if (generating) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-4">
        <Loader2 className="w-8 h-8 text-[#6c3478] animate-spin" />
        <p className="font-mono text-sm text-[#637895]">Generating onboarding document...</p>
      </div>
    );
  }

  return (
    <div>
      {error && <p className="font-mono text-xs text-rose-400 mb-4">{error}</p>}
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-[#263b59]">Onboarding Document</h2>
        <button
          onClick={handleGenerate}
          disabled={generating}
          className="px-3 py-1.5 rounded-md border border-[#c9ced8] text-[#496684] hover:text-[#6c3478] hover:border-[#6c3478]/40 text-xs font-mono flex items-center gap-1.5 transition"
        >
          <Sparkles className="w-3.5 h-3.5" />
          Regenerate
        </button>
      </div>
      <article className="prose-invert max-w-none">
        <MarkdownRenderer content={content || ""} />
      </article>
    </div>
  );
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  sources?: ChatSource[];
}

function ChatTab({ repoId }: { repoId: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, sending]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || sending) return;
    const question = input.trim();
    setInput("");
    setError(null);
    setMessages((m) => [...m, { role: "user", content: question }]);
    setSending(true);
    try {
      const res = await askChat(repoId, question);
      setMessages((m) => [...m, { role: "assistant", content: res.answer, sources: res.sources }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Chat failed");
      setMessages((m) => [...m, { role: "assistant", content: "Sorry, I couldn't process that request." }]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100vh-220px)] min-h-[400px]">
      <div ref={scrollRef} className="flex-1 overflow-y-auto space-y-4 pr-2">
        {messages.length === 0 && !sending && (
          <div className="flex flex-col items-center justify-center h-full text-center gap-3">
            <MessageSquare className="w-10 h-10 text-[#8ea1b8]" />
            <p className="text-[#637895] text-sm max-w-md">
              Ask a question about this repository. Answers are based on semantically similar code chunks found via embedding search.
            </p>
          </div>
        )}
        {messages.map((msg, i) => (
          <ChatBubble key={i} msg={msg} />
        ))}
        {sending && (
          <div className="flex items-center gap-2 text-[#7890aa] text-sm font-mono">
            <Loader2 className="w-4 h-4 animate-spin text-[#6c3478]" />
            Searching code and reasoning...
          </div>
        )}
        {error && <p className="font-mono text-xs text-rose-400">{error}</p>}
      </div>

      <form onSubmit={send} className="mt-4 flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about this codebase..."
          disabled={sending}
          className="flex-1 px-4 py-3 rounded-lg bg-[#f8f8f9] border border-[#c9ced8] text-[#263b59] placeholder-slate-500 font-mono text-sm focus:outline-none focus:border-[#6c3478]/60 focus:ring-1 focus:ring-[#6c3478]/30 transition"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="px-4 py-3 rounded-lg bg-[#607ba7] hover:bg-[#526d99] disabled:opacity-40 disabled:cursor-not-allowed text-[#263b59] font-semibold text-sm flex items-center justify-center gap-2 transition"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
}

function ChatBubble({ msg }: { msg: ChatMessage }) {
  const isUser = msg.role === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] rounded-lg px-4 py-3 ${
          isUser
            ? "bg-[#607ba7]/10 border border-[#6c3478]/20 text-[#263b59]"
            : "bg-[#f8f8f9] border border-[#d8dce3] text-[#263b59]"
        }`}
      >
        {isUser ? (
          <p className="font-mono text-sm whitespace-pre-wrap">{msg.content}</p>
        ) : (
          <div className="text-sm leading-relaxed">
            <MarkdownRenderer content={msg.content} />
            {msg.sources && msg.sources.length > 0 && <SourcesList sources={msg.sources} />}
          </div>
        )}
      </div>
    </div>
  );
}

function SourcesList({ sources }: { sources: ChatSource[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t border-[#d8dce3] pt-3">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 text-xs font-mono text-[#637895] hover:text-[#6c3478] transition"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        Sources ({sources.length})
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          {sources.map((src, i) => (
            <SourceItem key={i} source={src} />
          ))}
        </div>
      )}
    </div>
  );
}

function SourceItem({ source }: { source: ChatSource }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md border border-[#d8dce3] bg-[#f5f5f6] overflow-hidden">
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-[#131a1c] transition"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5 text-[#7890aa] shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 text-[#7890aa] shrink-0" />}
        <FileCode2 className="w-3.5 h-3.5 text-[#6c3478]/70 shrink-0" />
        <span className="font-mono text-xs text-[#496684] truncate flex-1">{source.filepath}</span>
        <span className="font-mono text-xs text-[#7890aa] shrink-0">
          {source.name ? `${source.name} ` : ""}L{source.startLine}-{source.endLine}
        </span>
      </button>
      {open && (
        <pre className="px-3 py-2 overflow-x-auto text-xs font-mono text-[#496684] bg-[#e4e5e9] border-t border-[#d8dce3] max-h-64 overflow-y-auto">
          {source.code}
        </pre>
      )}
    </div>
  );
}

// Minimal markdown renderer (headings, bold, lists, code blocks, inline code, paragraphs).
function MarkdownRenderer({ content }: { content: string }) {
  const blocks = parseMarkdown(content);
  return (
    <div className="space-y-3 text-[#496684]">
      {blocks.map((block, i) => {
        switch (block.type) {
          case "h1":
            return <h1 key={i} className="text-2xl font-semibold text-[#263b59] mt-6 mb-2">{renderInline(block.text)}</h1>;
          case "h2":
            return <h2 key={i} className="text-xl font-semibold text-[#263b59] mt-5 mb-2">{renderInline(block.text)}</h2>;
          case "h3":
            return <h3 key={i} className="text-lg font-semibold text-[#6c3478] mt-4 mb-1.5">{renderInline(block.text)}</h3>;
          case "h4":
            return <h4 key={i} className="text-base font-semibold text-[#263b59] mt-3 mb-1">{renderInline(block.text)}</h4>;
          case "ul":
            return (
              <ul key={i} className="list-disc list-inside space-y-1 text-sm text-[#496684] ml-2">
                {block.items!.map((it, j) => <li key={j}>{renderInline(it)}</li>)}
              </ul>
            );
          case "ol":
            return (
              <ol key={i} className="list-decimal list-inside space-y-1 text-sm text-[#496684] ml-2">
                {block.items!.map((it, j) => <li key={j}>{renderInline(it)}</li>)}
              </ol>
            );
          case "code":
            return (
              <pre key={i} className="px-4 py-3 rounded-lg bg-[#e4e5e9] border border-[#d8dce3] overflow-x-auto text-xs font-mono text-[#496684]">
                {block.text}
              </pre>
            );
          case "table":
            return (
              <div key={i} className="overflow-x-auto rounded-lg border border-[#c9ced8]">
                <table className="w-full text-sm text-left border-collapse">
                  <thead>
                    <tr className="bg-white/5">
                      {block.headers.map((h, hi) => (
                        <th key={hi} className="px-3 py-2 font-semibold text-[#263b59] border-b border-[#c9ced8] whitespace-nowrap">
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="border-b border-[#d8dce3] last:border-0">
                        {row.map((cell, ci) => (
                          <td key={ci} className="px-3 py-2 align-top text-[#496684]">{renderInline(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "p":
          default:
            return <p key={i} className="text-sm leading-relaxed">{renderInline(block.text)}</p>;
        }
      })}
    </div>
  );
}

type MdBlock =
  | { type: "h1" | "h2" | "h3" | "h4" | "p" | "code"; text: string }
  | { type: "ul" | "ol"; items: string[] }
  | { type: "table"; headers: string[]; rows: string[][] };

function splitTableRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|")) t = t.slice(0, -1);
  return t.split("|").map((c) => c.trim());
}

function parseMarkdown(md: string): MdBlock[] {
  const lines = md.split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Code fence
    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing fence
      blocks.push({ type: "code", text: codeLines.join("\n") });
      continue;
    }
    if (/^####\s/.test(line)) {
      blocks.push({ type: "h4", text: line.replace(/^####\s/, "") });
      i++;
      continue;
    }
    if (/^###\s/.test(line)) {
      blocks.push({ type: "h3", text: line.replace(/^###\s/, "") });
      i++;
      continue;
    }
    if (/^##\s/.test(line)) {
      blocks.push({ type: "h2", text: line.replace(/^##\s/, "") });
      i++;
      continue;
    }
    if (/^#\s/.test(line)) {
      blocks.push({ type: "h1", text: line.replace(/^#\s/, "") });
      i++;
      continue;
    }
    if (/^\s*[-*]\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s/, ""));
        i++;
      }
      blocks.push({ type: "ul", items });
      continue;
    }
    if (/^\s*\d+\.\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s/, ""));
        i++;
      }
      blocks.push({ type: "ol", items });
      continue;
    }
    // Table: header row starting with "|", followed by a separator row like |---|---|
    if (
      /^\s*\|/.test(line) &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2; // skip header row + separator row
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }
    if (line.trim() === "") {
      i++;
      continue;
    }
    // paragraph: collect consecutive non-empty lines
    const paraLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !/^#{1,4}\s/.test(lines[i]) && !/^\s*[-*]\s/.test(lines[i]) && !/^\s*\d+\.\s/.test(lines[i]) && !lines[i].trim().startsWith("```") && !/^\s*\|/.test(lines[i])) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: "p", text: paraLines.join(" ") });
  }
  return blocks;
}

function renderInline(text: string): React.ReactNode {
  // Handle **bold** and `inline code`
  const parts: React.ReactNode[] = [];
  let remaining = text;
  let key = 0;
  while (remaining.length > 0) {
    const boldMatch = remaining.match(/\*\*(.+?)\*\*/);
    const codeMatch = remaining.match(/`([^`]+)`/);
    const boldIdx = boldMatch ? remaining.indexOf(boldMatch[0]) : -1;
    const codeIdx = codeMatch ? remaining.indexOf(codeMatch[0]) : -1;
    if (boldIdx === -1 && codeIdx === -1) {
      parts.push(remaining);
      break;
    }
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
