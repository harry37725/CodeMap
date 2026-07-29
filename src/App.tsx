import { useEffect, useState, useCallback, useRef } from "react";
import {
  Github,
  Loader2,
  ArrowUpDown,
  ArrowDown,
  ArrowUp,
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
  ShieldCheck,
  ArrowRight,
  Zap,
  PanelLeft,
  PanelLeftClose,
  Plus,
  History,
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

type SortKey = "centrality_score" | "filepath" | "in_degree" | "out_degree";
type SortDir = "asc" | "desc";
type Tab = "files" | "onboarding" | "chat" | "graph";

const LOADING_STEPS = [
  "Cloning repo...",
  "Parsing files...",
  "Building dependency graph...",
  "Embedding code...",
];

const SIDEBAR_PREF_KEY = "codemap:sidebar-open";

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.replace(/\.git$/, "").replace(/^\//, "");
  } catch {
    return url;
  }
}

function StatusBadge({
  status,
  dim = false,
}: {
  status: Repo["status"];
  dim?: boolean;
}) {
  const map: Record<Repo["status"], string> = {
    pending: "bg-amber-500/15 text-amber-600 border-amber-500/30",
    processing: "bg-sky-500/15 text-sky-600 border-sky-500/30",
    complete: "bg-emerald-500/15 text-emerald-600 border-emerald-500/30",
    failed: "bg-rose-500/15 text-rose-600 border-rose-500/30",
  };
  return (
    <span
      className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 font-mono ${map[status]} ${dim ? "opacity-60" : ""}`}
    >
      {status}
    </span>
  );
}

// ---------------------------------------------------------------------------
// App shell: sidebar + routed content
// ---------------------------------------------------------------------------

export default function App() {
  type Route =
    | { name: "home" }
    | { name: "loading"; repoId: string; url: string }
    | { name: "results"; repoId: string };

  const [route, setRoute] = useState<Route>({ name: "home" });

  const [history, setHistory] = useState<Repo[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    const stored = window.localStorage.getItem(SIDEBAR_PREF_KEY);
    return stored === null ? true : stored === "true";
  });

  const refreshHistory = useCallback(async () => {
    try {
      const h = await fetchHistory();
      setHistory(h);
    } catch {
      /* ignore, sidebar just stays empty */
    }
  }, []);

  useEffect(() => {
    refreshHistory();
  }, [refreshHistory]);

  useEffect(() => {
    window.localStorage.setItem(SIDEBAR_PREF_KEY, String(sidebarOpen));
  }, [sidebarOpen]);

  useEffect(() => {
    const handle = () => {
      const hash = window.location.hash.slice(1);
      if (hash.startsWith("/repo/")) {
        const id = hash.slice("/repo/".length);
        if (id) setRoute({ name: "results", repoId: id });
        else setRoute({ name: "home" });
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

  const startAnalysis = useCallback(
    (url: string, repoId: string) => {
      setRoute({ name: "loading", repoId, url });
      refreshHistory();
    },
    [refreshHistory],
  );

  const activeRepoId =
    route.name === "results"
      ? route.repoId
      : route.name === "loading"
        ? route.repoId
        : null;

  return (
    <div className="h-screen overflow-hidden bg-[#e8e8ea] text-slate-700 flex">
      <Sidebar
        open={sidebarOpen}
        onToggle={() => setSidebarOpen((o) => !o)}
        history={history}
        activeRepoId={activeRepoId}
        onSelect={goToResults}
        onNewAnalysis={goHome}
      />

      <div className="flex-1 min-w-0 h-full overflow-y-auto">
        {route.name === "loading" && (
          <LoadingView
            repoId={route.repoId}
            url={route.url}
            onDone={goToResults}
            onHome={goHome}
          />
        )}
        {route.name === "results" && (
          <ResultsView repoId={route.repoId} onHome={goHome} />
        )}
        {route.name === "home" && <LandingView onAnalyze={startAnalysis} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

function Sidebar({
  open,
  onToggle,
  history,
  activeRepoId,
  onSelect,
  onNewAnalysis,
}: {
  open: boolean;
  onToggle: () => void;
  history: Repo[];
  activeRepoId: string | null;
  onSelect: (repoId: string) => void;
  onNewAnalysis: () => void;
}) {
  return (
    <aside
      className={`shrink-0 h-full border-r border-black/10 bg-[#0d0700] flex flex-col transition-[width] duration-200 ${
        open ? "w-[280px]" : "w-14"
      }`}
    >
      <div
        className={`flex items-center gap-2 px-3 py-4 shrink-0 ${open ? "" : "justify-center"}`}
      >
        {open && (
          <div className="flex items-center gap-2 min-w-0">
            <Network className="w-5 h-5 text-emerald-400 shrink-0" />
            <span className="font-mono font-semibold text-[#f0ebe6] text-sm truncate">
              CodeMap
            </span>
          </div>
        )}
        <button
          onClick={onToggle}
          title={open ? "Collapse sidebar" : "Expand sidebar"}
          className={`p-1.5 rounded-md text-[#f0ebe6]/60 hover:text-[#f0ebe6] hover:bg-white/5 transition ${open ? "ml-auto" : ""}`}
        >
          {open ? (
            <PanelLeftClose className="w-4 h-4" />
          ) : (
            <PanelLeft className="w-4 h-4" />
          )}
        </button>
      </div>

      <div className="px-2 shrink-0">
        <button
          onClick={onNewAnalysis}
          title="New analysis"
          className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-mono text-[#f0ebe6] bg-emerald-500/10 border border-emerald-500/20 hover:bg-emerald-500/15 transition ${
            open ? "" : "justify-center"
          }`}
        >
          <Plus className="w-4 h-4 text-emerald-400 shrink-0" />
          {open && <span>New analysis</span>}
        </button>
      </div>

      <div className="mt-5 flex-1 min-h-0 flex flex-col px-2">
        <div
          className={`flex items-center gap-1.5 px-1 mb-2 text-[#f0ebe6]/40 shrink-0 ${open ? "" : "justify-center"}`}
        >
          <History className="w-3.5 h-3.5 shrink-0" />
          {open && (
            <span className="text-xs font-mono uppercase tracking-wider">
              History
            </span>
          )}
        </div>

        {/* Only this list scrolls */}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pb-3">
          {history.length === 0 && open && (
            <p className="text-xs text-[#f0ebe6]/40 font-mono px-2 py-2">
              No analyses yet.
            </p>
          )}
          {history.map((repo) => {
            const active = repo.id === activeRepoId;
            return (
              <button
                key={repo.id}
                onClick={() => onSelect(repo.id)}
                title={shortUrl(repo.github_url)}
                className={`w-full flex items-center gap-2 rounded-lg px-2 py-2 text-left transition ${
                  active
                    ? "bg-emerald-500/10 border border-emerald-500/30"
                    : "border border-transparent hover:bg-white/5"
                } ${open ? "" : "justify-center"}`}
              >
                <FileCode2
                  className={`w-3.5 h-3.5 shrink-0 ${active ? "text-emerald-400" : "text-[#f0ebe6]/50"}`}
                />
                {open && (
                  <>
                    <span
                      className={`font-mono text-xs truncate flex-1 ${active ? "text-emerald-300" : "text-[#f0ebe6]/80"}`}
                    >
                      {shortUrl(repo.github_url)}
                    </span>
                    <StatusBadge status={repo.status} dim={!active} />
                  </>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Landing (unchanged)
// ---------------------------------------------------------------------------

function LandingView({
  onAnalyze,
}: {
  onAnalyze: (url: string, repoId: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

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
    <div className="min-h-full flex flex-col bg-[#e8e8ea]">
      <main className="flex-1 flex flex-col items-center justify-center px-6 py-20">
        <div className="w-full max-w-2xl text-center">
          <div className="inline-flex items-center gap-2 bg-[#0d0700] border border-white/10 rounded-full px-4 py-1.5 text-sm font-medium text-[#f0ebe6] mb-8">
            <Network className="w-3.5 h-3.5 text-[#f0ebe6]" />
            Understand an unfamiliar repository in minutes
          </div>

          <h1 className="text-4xl sm:text-5xl font-extrabold tracking-tight leading-tight mb-5">
            <span className="text-[#642e70]">See how a codebase </span>
            <span className="text-slate-500">actually fits together.</span>
          </h1>

          <p className="text-slate-600 mb-12 text-base sm:text-lg max-w-xl mx-auto">
            Paste any public GitHub repository. CodeMap maps dependencies,
            surfaces the files that matter most, and gives every new engineer a
            grounded path into the code.
          </p>

          <form onSubmit={submit} className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1 ">
              <Github className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-900 " />
              {!url && (
                <div className="absolute left-11 top-1/2 -translate-y-1/2 font-mono text-sm  pointer-events-none whitespace-nowrap">
                  <span className="text-[#1f1d1c]">https</span>
                  <span className="text-[#1f1d1c]">://github.com/</span>
                  <span className="text-amber-400">owner</span>
                  <span className="text-[#1f1d1c]">/repository</span>
                </div>
              )}
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                disabled={loading}
                className="w-full pl-11 pr-4 py-3.5 rounded-xl bg-[#b5854e] border border-white/10 text-white font-mono text-sm focus:outline-none focus:border-teal-500/60 focus:ring-1 focus:ring-teal-500/30 transition"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !url.trim()}
              className="px-6 py-3.5 rounded-xl bg-[#3b5a8c] hover:bg-teal-400 disabled:opacity-80 disabled:cursor-not-allowed text-[#0b0f10] font-semibold text-sm flex items-center justify-center gap-2 transition"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              {loading ? "Analyzing..." : "Map this repository"}
              {!loading && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>

          <div className="mt-4 flex items-center justify-center gap-2 text-xs font-medium text-[#3b5a8c]">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5" />
              Public repositories only
            </span>
            <span className="text-slate-600">·</span>
            <span className="inline-flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5" />
              No installation required
            </span>
          </div>

          {error && (
            <div className="mt-4 flex items-center justify-center gap-2 text-rose-500 text-sm">
              <AlertCircle className="w-4 h-4" />
              <span className="font-mono">{error}</span>
            </div>
          )}
        </div>
      </main>

      <footer className="py-5 text-center text-xs text-slate-600">
        CodeMap · dependency-graph centrality ranking + RAG
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

function LoadingView({
  repoId,
  url,
  onDone,
  onHome,
}: {
  repoId: string;
  url: string;
  onDone: (id: string) => void;
  onHome: () => void;
}) {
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
        if (!repo || repo.status !== "complete")
          throw new Error("Analysis timed out");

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
    <div className="min-h-full flex flex-col items-center justify-center px-6 py-16 bg-[#e8e8ea]">
      <div className="w-full max-w-md">
        <p className="text-center font-mono text-sm text-slate-500 mb-8 truncate">
          {shortUrl(url)}
        </p>
        <div className="space-y-4">
          {LOADING_STEPS.map((step, i) => {
            const state =
              i < stepIdx ? "done" : i === stepIdx ? "active" : "pending";
            return (
              <div key={step} className="flex items-center gap-3">
                <div className="w-6 h-6 flex items-center justify-center shrink-0">
                  {state === "done" ? (
                    <div className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                  ) : state === "active" ? (
                    <Loader2 className="w-5 h-5 text-[#642e70] animate-spin" />
                  ) : (
                    <div className="w-2.5 h-2.5 rounded-full border border-slate-400" />
                  )}
                </div>
                <span
                  className={`font-mono text-sm ${
                    state === "active"
                      ? "text-[#642e70]"
                      : state === "done"
                        ? "text-slate-500"
                        : "text-slate-400"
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
            <div className="flex items-center justify-center gap-2 text-rose-500 text-sm mb-4">
              <AlertCircle className="w-4 h-4" />
              <span className="font-mono">{error}</span>
            </div>
            <button
              onClick={onHome}
              className="text-[#3b5a8c] hover:opacity-80 text-sm font-mono"
            >
              Back to home
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

function ResultsView({
  repoId,
  onHome,
}: {
  repoId: string;
  onHome: () => void;
}) {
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
    <div className="min-h-full flex flex-col bg-[#e8e8ea]">
      <header className="border-b border-black/10">
        <div className="max-w-6xl mx-auto px-6 py-5 flex items-center gap-2.5">
          <button
            onClick={onHome}
            className="flex items-center gap-1.5 text-sm text-slate-500 hover:text-[#642e70] transition font-mono"
          >
            <ChevronLeft className="w-4 h-4" />
            New analysis
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl mx-auto w-full px-6 py-8">
        {loading ? (
          <div className="flex items-center justify-center py-32">
            <Loader2 className="w-6 h-6 text-[#642e70] animate-spin" />
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center py-32 gap-3">
            <AlertCircle className="w-6 h-6 text-rose-500" />
            <p className="font-mono text-sm text-rose-500">{error}</p>
            <button
              onClick={onHome}
              className="text-[#3b5a8c] hover:opacity-80 text-sm font-mono mt-2"
            >
              Back to home
            </button>
          </div>
        ) : (
          <>
            <div className="mb-6">
              <div className="flex items-center gap-2 text-slate-500 text-sm mb-1.5">
                <Github className="w-4 h-4" />
                <span className="font-mono">
                  {repo ? shortUrl(repo.github_url) : ""}
                </span>
                {repo && <StatusBadge status={repo.status} />}
              </div>
            </div>

            <div className="flex items-center gap-1 mb-6 border-b border-black/10">
              <TabButton
                active={tab === "files"}
                onClick={() => setTab("files")}
                icon={<Table2 className="w-4 h-4" />}
                label="Files"
              />
              <TabButton
                active={tab === "onboarding"}
                onClick={() => setTab("onboarding")}
                icon={<BookOpen className="w-4 h-4" />}
                label="Onboarding Doc"
              />
              <TabButton
                active={tab === "chat"}
                onClick={() => setTab("chat")}
                icon={<MessageSquare className="w-4 h-4" />}
                label="Chat"
              />
              <TabButton
                active={tab === "graph"}
                onClick={() => setTab("graph")}
                icon={<Network className="w-4 h-4" />}
                label="Graph"
              />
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

function TabButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-2 px-4 py-2.5 text-sm font-mono transition border-b-2 -mb-px ${
        active
          ? "text-[#642e70] border-[#642e70]"
          : "text-slate-500 border-transparent hover:text-slate-700"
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
    if (key !== sortKey)
      return <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />;
    return sortDir === "asc" ? (
      <ArrowUp className="w-3.5 h-3.5 text-[#642e70]" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-[#642e70]" />
    );
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="w-6 h-6 text-[#642e70] animate-spin" />
      </div>
    );
  }
  if (error) {
    return (
      <p className="font-mono text-sm text-rose-500 text-center py-16">
        {error}
      </p>
    );
  }

  if (files.length === 0) {
    return (
      <div className="text-center py-32 text-slate-500 font-mono text-sm">
        No supported source files found in this repository.
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-black/10 overflow-hidden bg-white">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-black/10 bg-black/[0.02]">
              <th className="text-left">
                <button
                  onClick={() => toggleSort("filepath")}
                  className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-slate-500 hover:text-[#642e70] transition"
                >
                  File Path {sortIcon("filepath")}
                </button>
              </th>
              <th className="text-right">
                <button
                  onClick={() => toggleSort("centrality_score")}
                  className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-slate-500 hover:text-[#642e70] transition ml-auto"
                >
                  Centrality {sortIcon("centrality_score")}
                </button>
              </th>
              <th className="text-right">
                <button
                  onClick={() => toggleSort("in_degree")}
                  className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-slate-500 hover:text-[#642e70] transition ml-auto"
                >
                  Files Depending On This {sortIcon("in_degree")}
                </button>
              </th>
              <th className="text-right">
                <button
                  onClick={() => toggleSort("out_degree")}
                  className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-slate-500 hover:text-[#642e70] transition ml-auto"
                >
                  Files This Depends On {sortIcon("out_degree")}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((f) => (
              <tr
                key={f.id}
                className="border-b border-black/5 last:border-0 hover:bg-black/[0.02] transition"
              >
                <td className="px-4 py-3 font-mono text-sm text-slate-700">
                  <div className="flex items-center gap-2.5">
                    <FileCode2 className="w-4 h-4 text-slate-400 shrink-0" />
                    <span className="truncate">{f.filepath}</span>
                  </div>
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="flex items-center justify-end gap-2">
                    <div className="w-16 h-1.5 rounded-full bg-black/5 overflow-hidden">
                      <div
                        className="h-full bg-[#642e70] rounded-full"
                        style={{
                          width: `${(f.centrality_score / maxScore) * 100}%`,
                        }}
                      />
                    </div>
                    <span className="font-mono text-sm text-[#642e70] w-16 text-right">
                      {f.centrality_score.toFixed(4)}
                    </span>
                  </div>
                </td>
                <td className="px-4 py-3 text-right font-mono text-sm text-slate-600">
                  {f.in_degree}
                </td>
                <td className="px-4 py-3 text-right font-mono text-sm text-slate-600">
                  {f.out_degree}
                </td>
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
        <Loader2 className="w-6 h-6 text-[#642e70] animate-spin" />
      </div>
    );
  }

  if (!content && !generating) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-5">
        <BookOpen className="w-10 h-10 text-slate-400" />
        <p className="text-slate-500 text-sm max-w-md text-center">
          No onboarding document has been generated yet. Generate one from the
          top 15 most central files.
        </p>
        {error && <p className="font-mono text-xs text-rose-500">{error}</p>}
        <button
          onClick={handleGenerate}
          className="px-5 py-2.5 rounded-lg bg-[#3b5a8c] hover:opacity-90 text-white font-semibold text-sm flex items-center gap-2 transition"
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
        <Loader2 className="w-8 h-8 text-[#642e70] animate-spin" />
        <p className="font-mono text-sm text-slate-500">
          Generating onboarding document...
        </p>
      </div>
    );
  }

  return (
    <div>
      {error && <p className="font-mono text-xs text-rose-500 mb-4">{error}</p>}
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-slate-800">
          Onboarding Document
        </h2>
        <button
          onClick={handleGenerate}
          disabled={generating}
          className="px-3 py-1.5 rounded-md border border-black/10 text-slate-600 hover:text-[#642e70] hover:border-[#642e70]/40 text-xs font-mono flex items-center gap-1.5 transition"
        >
          <Sparkles className="w-3.5 h-3.5" />
          Regenerate
        </button>
      </div>
      <article className="prose max-w-none">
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
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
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
      setMessages((m) => [
        ...m,
        { role: "assistant", content: res.answer, sources: res.sources },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Chat failed");
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          content: "Sorry, I couldn't process that request.",
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100vh-220px)] min-h-[400px]">
      <div ref={scrollRef} className="flex-1 overflow-y-auto space-y-4 pr-2">
        {messages.length === 0 && !sending && (
          <div className="flex flex-col items-center justify-center h-full text-center gap-3">
            <MessageSquare className="w-10 h-10 text-slate-400" />
            <p className="text-slate-500 text-sm max-w-md">
              Ask a question about this repository. Answers are based on
              semantically similar code chunks found via embedding search.
            </p>
          </div>
        )}
        {messages.map((msg, i) => (
          <ChatBubble key={i} msg={msg} />
        ))}
        {sending && (
          <div className="flex items-center gap-2 text-slate-500 text-sm font-mono">
            <Loader2 className="w-4 h-4 animate-spin text-[#642e70]" />
            Searching code and reasoning...
          </div>
        )}
        {error && <p className="font-mono text-xs text-rose-500">{error}</p>}
      </div>

      <form onSubmit={send} className="mt-4 flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about this codebase..."
          disabled={sending}
          className="flex-1 px-4 py-3 rounded-lg bg-white border border-black/10 text-slate-800 placeholder-slate-400 font-mono text-sm focus:outline-none focus:border-[#642e70]/60 focus:ring-1 focus:ring-[#642e70]/20 transition"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="px-4 py-3 rounded-lg bg-[#3b5a8c] hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-sm flex items-center justify-center gap-2 transition"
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
            ? "bg-[#642e70]/10 border border-[#642e70]/20 text-slate-800"
            : "bg-white border border-black/10 text-slate-700"
        }`}
      >
        {isUser ? (
          <p className="font-mono text-sm whitespace-pre-wrap">{msg.content}</p>
        ) : (
          <div className="text-sm leading-relaxed">
            <MarkdownRenderer content={msg.content} />
            {msg.sources && msg.sources.length > 0 && (
              <SourcesList sources={msg.sources} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SourcesList({ sources }: { sources: ChatSource[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t border-black/10 pt-3">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 text-xs font-mono text-slate-500 hover:text-[#642e70] transition"
      >
        {open ? (
          <ChevronDown className="w-3.5 h-3.5" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5" />
        )}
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
    <div className="rounded-md border border-black/10 bg-black/[0.02] overflow-hidden">
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-black/[0.03] transition"
      >
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        )}
        <FileCode2 className="w-3.5 h-3.5 text-[#642e70]/70 shrink-0" />
        <span className="font-mono text-xs text-slate-700 truncate flex-1">
          {source.filepath}
        </span>
        <span className="font-mono text-xs text-slate-400 shrink-0">
          {source.name ? `${source.name} ` : ""}L{source.startLine}-
          {source.endLine}
        </span>
      </button>
      {open && (
        <pre className="px-3 py-2 overflow-x-auto text-xs font-mono text-slate-700 bg-white border-t border-black/10 max-h-64 overflow-y-auto">
          {source.code}
        </pre>
      )}
    </div>
  );
}

// Minimal markdown renderer (headings, bold, lists, code blocks, inline code, paragraphs, tables).
function MarkdownRenderer({ content }: { content: string }) {
  const blocks = parseMarkdown(content);
  return (
    <div className="space-y-3 text-slate-700">
      {blocks.map((block, i) => {
        switch (block.type) {
          case "h1":
            return (
              <h1
                key={i}
                className="text-2xl font-semibold text-slate-800 mt-6 mb-2"
              >
                {renderInline(block.text)}
              </h1>
            );
          case "h2":
            return (
              <h2
                key={i}
                className="text-xl font-semibold text-slate-800 mt-5 mb-2"
              >
                {renderInline(block.text)}
              </h2>
            );
          case "h3":
            return (
              <h3
                key={i}
                className="text-lg font-semibold text-[#642e70] mt-4 mb-1.5"
              >
                {renderInline(block.text)}
              </h3>
            );
          case "h4":
            return (
              <h4
                key={i}
                className="text-base font-semibold text-slate-800 mt-3 mb-1"
              >
                {renderInline(block.text)}
              </h4>
            );
          case "ul":
            return (
              <ul
                key={i}
                className="list-disc list-inside space-y-1 text-sm text-slate-700 ml-2"
              >
                {block.items!.map((it, j) => (
                  <li key={j}>{renderInline(it)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol
                key={i}
                className="list-decimal list-inside space-y-1 text-sm text-slate-700 ml-2"
              >
                {block.items!.map((it, j) => (
                  <li key={j}>{renderInline(it)}</li>
                ))}
              </ol>
            );
          case "code":
            return (
              <pre
                key={i}
                className="px-4 py-3 rounded-lg bg-black/[0.03] border border-black/10 overflow-x-auto text-xs font-mono text-slate-700"
              >
                {block.text}
              </pre>
            );
          case "table":
            return (
              <div
                key={i}
                className="overflow-x-auto rounded-lg border border-black/10"
              >
                <table className="w-full text-sm text-left border-collapse">
                  <thead>
                    <tr className="bg-black/[0.03]">
                      {block.headers.map((h, hi) => (
                        <th
                          key={hi}
                          className="px-3 py-2 font-semibold text-slate-800 border-b border-black/10 whitespace-nowrap"
                        >
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr
                        key={ri}
                        className="border-b border-black/5 last:border-0"
                      >
                        {row.map((cell, ci) => (
                          <td
                            key={ci}
                            className="px-3 py-2 align-top text-slate-700"
                          >
                            {renderInline(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "p":
          default:
            return (
              <p key={i} className="text-sm leading-relaxed">
                {renderInline(block.text)}
              </p>
            );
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
    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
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
    if (
      /^\s*\|/.test(line) &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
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
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^#{1,4}\s/.test(lines[i]) &&
      !/^\s*[-*]\s/.test(lines[i]) &&
      !/^\s*\d+\.\s/.test(lines[i]) &&
      !lines[i].trim().startsWith("```") &&
      !/^\s*\|/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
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
    if (boldIdx === -1 && codeIdx === -1) {
      parts.push(remaining);
      break;
    }
    if (codeIdx !== -1 && (boldIdx === -1 || codeIdx < boldIdx)) {
      parts.push(remaining.slice(0, codeIdx));
      parts.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 rounded bg-black/[0.05] border border-black/10 text-[#642e70] font-mono text-xs"
        >
          {codeMatch![1]}
        </code>,
      );
      remaining = remaining.slice(codeIdx + codeMatch![0].length);
    } else {
      parts.push(remaining.slice(0, boldIdx));
      parts.push(
        <strong key={key++} className="font-semibold text-slate-800">
          {boldMatch![1]}
        </strong>,
      );
      remaining = remaining.slice(boldIdx + boldMatch![0].length);
    }
  }
  return parts;
}
