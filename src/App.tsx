import { useEffect, useState, useCallback, useRef } from "react";
import { type User } from "@supabase/supabase-js";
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
  Bell,
} from "lucide-react";
import {
  supabase,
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
import Sidebar, { type NavItem } from "@/components/Sidebar";
import AuthView from "@/components/AuthView";
import SettingsView from "@/components/SettingsView";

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
    processing: "bg-sky-500/15 text-[#00f0ff] border-sky-500/30",
    complete: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    failed: "bg-rose-500/15 text-rose-400 border-rose-500/30",
  };
  return (
    <span className={`text-xs px-2.5 py-0.5 rounded-full border ${map[status]} font-mono font-semibold`}>
      {status}
    </span>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [activeNav, setActiveNav] = useState<NavItem>("dashboard");
  const [showAuth, setShowAuth] = useState(false);
  const [selectedRepoId, setSelectedRepoId] = useState<string | null>(null);

  // Loading view state
  const [loadingState, setLoadingState] = useState<{ repoId: string; url: string } | null>(null);

  // Auth listener
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setUser(data.user || null));
    const { data: authListener } = supabase.auth.onAuthStateChange((_, session) => {
      setUser(session?.user || null);
    });
    return () => authListener.subscription.unsubscribe();
  }, []);

  // Hash listener for direct links
  useEffect(() => {
    const handleHash = () => {
      const hash = window.location.hash.slice(1);
      if (hash.startsWith("/repo/")) {
        const id = hash.slice("/repo/".length);
        if (id) {
          setSelectedRepoId(id);
          setActiveNav("analyses");
        }
      } else if (hash.startsWith("/solve")) {
        setActiveNav("issues");
      } else if (hash.startsWith("/settings")) {
        setActiveNav("settings");
      }
    };
    handleHash();
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, []);

  const handleStartAnalysis = (url: string, repoId?: string) => {
    if (repoId) {
      setLoadingState({ repoId, url });
    }
  };

  const handleFinishAnalysis = (repoId: string) => {
    setLoadingState(null);
    setSelectedRepoId(repoId);
    window.location.hash = `/repo/${repoId}`;
    setActiveNav("analyses");
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    setUser(null);
  };

  if (showAuth) {
    return <AuthView onSuccess={() => setShowAuth(false)} onCancel={() => setShowAuth(false)} />;
  }

  if (loadingState) {
    return (
      <LoadingView
        repoId={loadingState.repoId}
        url={loadingState.url}
        onDone={handleFinishAnalysis}
        onHome={() => setLoadingState(null)}
      />
    );
  }

  return (
    <div className="flex h-screen w-full bg-[#080d12] text-[#dce8f5] font-sans overflow-hidden">
      {/* Left Sidebar matching reference images */}
      <Sidebar
        activeNav={activeNav}
        onNavigate={(nav) => {
          setActiveNav(nav);
          if (nav === "dashboard") window.location.hash = "";
          if (nav === "issues") window.location.hash = "/solve";
          if (nav === "settings") window.location.hash = "/settings";
        }}
        user={user}
        onAuthClick={() => setShowAuth(true)}
        onSignOut={handleSignOut}
      />

      {/* Main Workspace Frame */}
      <div className="flex-1 flex flex-col min-w-0 bg-[#080d12] overflow-hidden">
        {/* IDE Top Bar matching reference images */}
        <header className="h-14 bg-[#0c1319] border-b border-[#1a2634] px-6 flex items-center justify-between shrink-0 select-none">
          <div className="flex items-center gap-3 font-mono text-xs text-[#8ea1b8]">
            <Github className="w-4 h-4 text-[#25d5c2]" />
            <span className="text-white font-semibold">
              {activeNav === "analyses" && selectedRepoId
                ? `CodeMap — ${selectedRepoId} Results`
                : activeNav === "dashboard"
                ? "CodeMap — Dashboard Workspace"
                : activeNav === "issues"
                ? "CodeMap — Dependency Issue Resolver"
                : "CodeMap — Settings"}
            </span>
          </div>

          <div className="flex items-center gap-4">
            <button
              onClick={() => {
                setActiveNav("dashboard");
                window.location.hash = "";
              }}
              className="px-3.5 py-1.5 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] text-[#080d12] font-mono text-xs font-bold transition flex items-center gap-1.5 shadow-md shadow-[#25d5c2]/10"
            >
              + New Analysis
            </button>

            <button className="p-1.5 text-[#8ea1b8] hover:text-white transition" title="Notifications">
              <Bell className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-1.5 font-mono text-[10px] text-[#25d5c2] uppercase tracking-wider font-semibold">
              <span className="w-2 h-2 rounded-full bg-[#25d5c2] animate-pulse" />
              CONNECTED
            </div>
          </div>
        </header>

        {/* View Content Body */}
        <main className="flex-1 overflow-y-auto p-8 bg-[#080d12]">
          {activeNav === "dashboard" && (
            <DashboardView
              user={user}
              onAnalyze={handleStartAnalysis}
              onOpenRepo={(repoId) => {
                setSelectedRepoId(repoId);
                window.location.hash = `/repo/${repoId}`;
                setActiveNav("analyses");
              }}
            />
          )}

          {activeNav === "analyses" && (
            <AnalysesView
              repoId={selectedRepoId}
              onHome={() => setActiveNav("dashboard")}
            />
          )}

          {activeNav === "issues" && (
            <IssueSolverView
              user={user}
              onHome={() => setActiveNav("dashboard")}
              onRequireAuth={() => setShowAuth(true)}
            />
          )}

          {activeNav === "settings" && (
            <SettingsView
              user={user}
              onSignOut={handleSignOut}
              onRequireAuth={() => setShowAuth(true)}
            />
          )}
        </main>
      </div>
    </div>
  );
}

// ─── Dashboard View (matching reference images media_1787910513525.png) ────────
function DashboardView({
  user,
  onAnalyze,
  onOpenRepo,
}: {
  user: User | null;
  onAnalyze: (url: string, repoId?: string) => void;
  onOpenRepo: (repoId: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [history, setHistory] = useState<Repo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const userName = user?.user_metadata?.full_name?.split(" ")[0] || user?.email?.split("@")[0] || "Alex";

  const loadHistoryData = useCallback(async () => {
    try {
      const h = await fetchHistory();
      setHistory(h);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    loadHistoryData();
  }, [loadHistoryData]);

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
    <div className="max-w-5xl mx-auto space-y-8">
      {/* Welcome Header */}
      <div>
        <h1 className="text-2xl font-bold font-mono text-white tracking-tight mb-1">
          Welcome Back, {userName}
        </h1>
        <p className="text-xs text-[#8ea1b8] font-mono">
          CodeMap static analysis platform & dependency graph engine.
        </p>
      </div>

      {/* New Repository Analysis Input Card */}
      <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-mono font-bold text-white">New Repository Analysis</h2>
        <p className="text-xs text-[#8ea1b8] font-mono">
          Paste any public GitHub repository URL below to generate deep architectural insights and coupling graphs.
        </p>

        <form onSubmit={submit} className="flex flex-col sm:flex-row gap-3 pt-1">
          <div className="relative flex-1">
            <Github className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[#526882]" />
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/owner/repository"
              disabled={loading}
              className="w-full pl-11 pr-4 py-3 rounded-xl bg-[#080d12] border border-[#1a2634] text-white placeholder-slate-600 font-mono text-xs focus:outline-none focus:border-[#25d5c2] transition"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !url.trim()}
            className="px-6 py-3 rounded-xl bg-[#25d5c2] hover:bg-[#1fc3b1] disabled:opacity-40 text-[#080d12] font-mono font-bold text-xs flex items-center justify-center gap-2 transition shadow-md shadow-[#25d5c2]/10"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {loading ? "Analyzing..." : "Analyze Repository"}
          </button>
        </form>

        {error && (
          <div className="flex items-center gap-2 text-rose-400 text-xs font-mono pt-1">
            <AlertCircle className="w-4 h-4" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center gap-6 pt-2 font-mono text-[11px] text-[#526882]">
          <span className="flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-[#25d5c2]" /> Public repositories only
          </span>
          <span className="flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[#25d5c2]" /> No installation required
          </span>
        </div>
      </div>

      {/* Recent Analyses List matching reference media_1787910513525.png */}
      <div className="space-y-4">
        <h2 className="text-sm font-mono font-bold text-white uppercase tracking-wider">
          Recent Analyses
        </h2>

        {history.length === 0 ? (
          <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-8 text-center text-xs font-mono text-[#526882]">
            Your analyzed repositories will appear here.
          </div>
        ) : (
          <div className="space-y-3">
            {history.map((repo) => (
              <div
                key={repo.id}
                className="bg-[#0c1319] border border-[#1a2634] hover:border-[#25d5c2]/40 rounded-2xl p-4 flex items-center justify-between transition group"
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-[#25d5c2]">
                    <Github className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-mono text-sm font-bold text-white group-hover:text-[#25d5c2] transition">
                      {shortUrl(repo.github_url)}
                    </h3>
                    <p className="font-mono text-[10px] text-[#526882]">
                      Branch: main · analyzed {new Date(repo.created_at).toLocaleDateString()}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-4">
                  <StatusBadge status={repo.status} />
                  <button
                    onClick={() => onOpenRepo(repo.id)}
                    className="px-4 py-2 rounded-xl bg-white/5 hover:bg-[#25d5c2]/15 text-[#25d5c2] font-mono text-xs font-semibold flex items-center gap-1.5 transition"
                  >
                    View Results <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Analyses View (matching reference media_1787910513523.png) ──────────────
function AnalysesView({ repoId, onHome }: { repoId: string | null; onHome: () => void }) {
  const [tab, setTab] = useState<Tab>("files");
  const [repo, setRepo] = useState<Repo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!repoId) {
      setLoading(false);
      return;
    }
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

  if (!repoId) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-4 text-center">
        <Network className="w-12 h-12 text-[#25d5c2]" />
        <h2 className="text-xl font-bold font-mono text-white">No Repository Selected</h2>
        <p className="text-xs text-[#8ea1b8] font-mono">Select a repository from Dashboard or analyze a new one.</p>
        <button
          onClick={onHome}
          className="mt-2 px-6 py-2.5 rounded-xl bg-[#25d5c2] text-[#080d12] font-mono text-xs font-bold"
        >
          Back to Dashboard
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Header bar for repo */}
      <div className="flex items-center justify-between border-b border-[#1a2634] pb-4">
        <div className="flex items-center gap-3">
          <Github className="w-5 h-5 text-[#25d5c2]" />
          <h1 className="font-mono text-xl font-bold text-white">{repo ? shortUrl(repo.github_url) : ""}</h1>
          {repo && <StatusBadge status={repo.status} />}
        </div>
      </div>

      {/* Tabs list matching reference media_1787910513523.png */}
      <div className="flex items-center gap-1 border-b border-[#1a2634]">
        <TabButton active={tab === "files"} onClick={() => setTab("files")} icon={<Table2 className="w-4 h-4" />} label="Files" />
        <TabButton active={tab === "onboarding"} onClick={() => setTab("onboarding")} icon={<BookOpen className="w-4 h-4" />} label="Onboarding Doc" />
        <TabButton active={tab === "chat"} onClick={() => setTab("chat")} icon={<MessageSquare className="w-4 h-4" />} label="Chat" />
        <TabButton active={tab === "graph"} onClick={() => setTab("graph")} icon={<Network className="w-4 h-4" />} label="Graph" />
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-32">
          <Loader2 className="w-6 h-6 text-[#25d5c2] animate-spin" />
        </div>
      ) : error ? (
        <div className="flex flex-col items-center justify-center py-32 gap-3">
          <AlertCircle className="w-6 h-6 text-rose-400" />
          <p className="font-mono text-xs text-rose-400">{error}</p>
        </div>
      ) : (
        <>
          {tab === "files" && <FilesTab repoId={repoId} />}
          {tab === "onboarding" && <OnboardingTab repoId={repoId} />}
          {tab === "chat" && <ChatTab repoId={repoId} />}
          {tab === "graph" && <GraphTab repoId={repoId} />}
        </>
      )}
    </div>
  );
}

function TabButton({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-2 px-5 py-3 text-xs font-mono transition border-b-2 -mb-px font-semibold ${
        active
          ? "text-[#25d5c2] border-[#25d5c2] bg-[#25d5c2]/5"
          : "text-[#8ea1b8] border-transparent hover:text-white"
      }`}
    >
      {icon}
      {label}
    </button>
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
    <div className="min-h-screen bg-[#080d12] text-[#dce8f5] flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#0c1319] border border-[#1a2634] rounded-2xl p-8 space-y-6 text-center">
        <div className="flex justify-center">
          <div className="w-12 h-12 rounded-2xl bg-[#25d5c2]/15 border border-[#25d5c2]/30 flex items-center justify-center text-[#25d5c2]">
            <Network className="w-6 h-6 animate-pulse" />
          </div>
        </div>

        <div>
          <h2 className="font-mono text-lg font-bold text-white mb-1">Analyzing Repository</h2>
          <p className="font-mono text-xs text-[#25d5c2] truncate">{shortUrl(url)}</p>
        </div>

        <div className="space-y-4 text-left">
          {LOADING_STEPS.map((step, i) => {
            const state = i < stepIdx ? "done" : i === stepIdx ? "active" : "pending";
            return (
              <div key={step} className="flex items-center gap-3">
                <div className="w-6 h-6 flex items-center justify-center shrink-0">
                  {state === "done" ? (
                    <div className="w-2.5 h-2.5 rounded-full bg-[#25d5c2]" />
                  ) : state === "active" ? (
                    <Loader2 className="w-5 h-5 text-[#25d5c2] animate-spin" />
                  ) : (
                    <div className="w-2.5 h-2.5 rounded-full border border-[#526882]" />
                  )}
                </div>
                <span className={`font-mono text-xs ${state === "active" ? "text-[#25d5c2] font-bold" : "text-[#8ea1b8]"}`}>
                  {step}
                </span>
              </div>
            );
          })}
        </div>

        {error && (
          <div className="space-y-4 pt-2">
            <div className="flex items-center justify-center gap-2 text-rose-400 font-mono text-xs">
              <AlertCircle className="w-4 h-4" />
              <span>{error}</span>
            </div>
            <button onClick={onHome} className="text-[#25d5c2] hover:underline font-mono text-xs font-semibold">
              Back to Home
            </button>
          </div>
        )}
      </div>
    </div>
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
    if (key !== sortKey) return <ArrowUpDown className="w-3.5 h-3.5 text-[#526882]" />;
    return sortDir === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-[#25d5c2]" /> : <ArrowDown className="w-3.5 h-3.5 text-[#25d5c2]" />;
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="w-6 h-6 text-[#25d5c2] animate-spin" />
      </div>
    );
  }
  if (error) {
    return <p className="font-mono text-xs text-rose-400 text-center py-16">{error}</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold font-mono text-white">File Centrality Rankings</h2>
          <p className="text-xs text-[#8ea1b8] font-mono">
            Files prioritized by network centrality, indicating architectural impact across import paths.
          </p>
        </div>
      </div>

      <div className="rounded-2xl border border-[#1a2634] overflow-hidden bg-[#0c1319]">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-[#1a2634] bg-[#080d12]">
                <th className="text-left">
                  <button onClick={() => toggleSort("filepath")} className="flex items-center gap-1.5 px-5 py-3.5 text-xs font-mono uppercase tracking-wider text-[#8ea1b8] hover:text-[#25d5c2] transition">
                    File Path {sortIcon("filepath")}
                  </button>
                </th>
                <th className="text-right">
                  <button onClick={() => toggleSort("centrality_score")} className="flex items-center gap-1.5 px-5 py-3.5 text-xs font-mono uppercase tracking-wider text-[#8ea1b8] hover:text-[#25d5c2] transition ml-auto">
                    Centrality Score {sortIcon("centrality_score")}
                  </button>
                </th>
                <th className="text-right">
                  <button onClick={() => toggleSort("in_degree")} className="flex items-center gap-1.5 px-5 py-3.5 text-xs font-mono uppercase tracking-wider text-[#8ea1b8] hover:text-[#25d5c2] transition ml-auto">
                    Connections Count {sortIcon("in_degree")}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((f) => (
                <tr key={f.id} className="border-b border-[#1a2634] last:border-0 hover:bg-white/5 transition">
                  <td className="px-5 py-3.5 font-mono text-xs text-[#dce8f5]">
                    <div className="flex items-center gap-2.5">
                      <FileCode2 className="w-4 h-4 text-[#8ea1b8] shrink-0" />
                      <span className="truncate">{f.filepath}</span>
                    </div>
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="flex items-center justify-end gap-3">
                      <div className="w-20 h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div className="h-full bg-[#25d5c2] rounded-full" style={{ width: `${(f.centrality_score / maxScore) * 100}%` }} />
                      </div>
                      <span className="font-mono text-xs text-[#25d5c2] w-14 text-right">{f.centrality_score.toFixed(3)}</span>
                    </div>
                  </td>
                  <td className="px-5 py-3.5 text-right font-mono text-xs text-[#8ea1b8]">{f.in_degree} imports</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
        <Loader2 className="w-6 h-6 text-[#25d5c2] animate-spin" />
      </div>
    );
  }

  if (!content && !generating) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-4 bg-[#0c1319] border border-[#1a2634] rounded-2xl">
        <BookOpen className="w-10 h-10 text-[#8ea1b8]" />
        <p className="text-[#8ea1b8] font-mono text-xs max-w-md text-center">
          No onboarding document has been generated yet. Synthesize one from the top central files.
        </p>
        <button
          onClick={handleGenerate}
          className="px-6 py-3 rounded-xl bg-[#25d5c2] text-[#080d12] font-mono font-bold text-xs flex items-center gap-2 transition"
        >
          <Sparkles className="w-4 h-4" />
          Generate Onboarding Guide
        </button>
      </div>
    );
  }

  return (
    <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl p-8">
      <div className="flex items-center justify-between mb-6 border-b border-[#1a2634] pb-4">
        <h2 className="text-lg font-bold font-mono text-white">Onboarding Document</h2>
        <button
          onClick={handleGenerate}
          disabled={generating}
          className="px-4 py-2 rounded-xl border border-[#1a2634] text-[#25d5c2] hover:bg-[#25d5c2]/10 font-mono text-xs flex items-center gap-1.5 transition"
        >
          <Sparkles className="w-3.5 h-3.5" />
          Regenerate
        </button>
      </div>
      <article className="prose-invert font-mono text-xs text-[#8ea1b8] leading-relaxed">
        <MarkdownRenderer content={content || ""} />
      </article>
    </div>
  );
}

function ChatTab({ repoId }: { repoId: string }) {
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; content: string; sources?: ChatSource[] }[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    <div className="bg-[#0c1319] border border-[#1a2634] rounded-2xl flex flex-col h-[600px] overflow-hidden">
      <div className="flex-1 overflow-y-auto p-6 space-y-4 font-mono text-xs">
        {messages.length === 0 && !sending && (
          <div className="flex flex-col items-center justify-center h-full text-center gap-3">
            <MessageSquare className="w-10 h-10 text-[#8ea1b8]" />
            <p className="text-[#8ea1b8] max-w-md">
              Ask a question about this repository. Answers are retrieved via vector search over parsed code chunks.
            </p>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[85%] rounded-xl p-4 ${msg.role === "user" ? "bg-[#25d5c2]/15 border border-[#25d5c2]/30 text-white" : "bg-[#080d12] border border-[#1a2634] text-[#8ea1b8]"}`}>
              <MarkdownRenderer content={msg.content} />
            </div>
          </div>
        ))}
        {sending && (
          <div className="flex items-center gap-2 text-[#25d5c2]">
            <Loader2 className="w-4 h-4 animate-spin" />
            Searching code chunks & reasoning...
          </div>
        )}
      </div>

      <form onSubmit={send} className="p-4 border-t border-[#1a2634] bg-[#080d12] flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask a question about this codebase..."
          disabled={sending}
          className="flex-1 px-4 py-3 rounded-xl bg-[#0c1319] border border-[#1a2634] text-white font-mono text-xs focus:outline-none focus:border-[#25d5c2]"
        />
        <button type="submit" disabled={sending || !input.trim()} className="px-5 py-3 rounded-xl bg-[#25d5c2] text-[#080d12] font-semibold">
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
}

function MarkdownRenderer({ content }: { content: string }) {
  return <div className="space-y-3 whitespace-pre-wrap">{content}</div>;
}
