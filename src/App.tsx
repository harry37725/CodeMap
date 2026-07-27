import { useEffect, useState, useCallback } from "react";
import { Github, Search, Loader2, ArrowUpDown, ArrowDown, ArrowUp, FileCode2, Network, AlertCircle, Clock, ChevronLeft } from "lucide-react";
import {
  analyzeRepo,
  buildGraph,
  fetchFiles,
  fetchRepo,
  fetchHistory,
  type Repo,
  type FileRow,
} from "@/lib/supabase";

type SortKey = "centrality_score" | "filepath" | "in_degree" | "out_degree";
type SortDir = "asc" | "desc";

const LOADING_STEPS = [
  "Cloning repo...",
  "Parsing files...",
  "Building dependency graph...",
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
  const [route, setRoute] = useState<{ name: "home" } | { name: "loading"; repoId: string; url: string } | { name: "results"; repoId: string }>(
    { name: "home" }
  );

  // Parse hash route on mount.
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

  if (route.name === "loading") {
    return <LoadingView repoId={route.repoId} url={route.url} onDone={goToResults} onHome={goHome} />;
  }
  if (route.name === "results") {
    return <ResultsView repoId={route.repoId} onHome={goHome} />;
  }
  return <LandingView onAnalyze={(url, repoId) => setRoute({ name: "loading", repoId, url })} onOpen={goToResults} />;
}

function LandingView({
  onAnalyze,
  onOpen,
}: {
  onAnalyze: (url: string, repoId?: string) => void;
  onOpen: (repoId: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [history, setHistory] = useState<Repo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const h = await fetchHistory();
      setHistory(h);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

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
    <div className="min-h-screen bg-[#0b0f10] text-slate-200 flex flex-col">
      <header className="border-b border-white/5">
        <div className="max-w-5xl mx-auto px-6 py-5 flex items-center gap-2.5">
          <Network className="w-6 h-6 text-teal-400" />
          <span className="font-mono text-lg font-semibold tracking-tight text-white">CodeMap</span>
          <span className="ml-auto text-xs text-slate-500 font-mono">architectural importance analyzer</span>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center px-6 py-16">
        <div className="w-full max-w-2xl text-center">
          <h1 className="text-4xl sm:text-5xl font-semibold tracking-tight text-white mb-4">
            Find the files that <span className="text-teal-400">matter most</span>
          </h1>
          <p className="text-slate-400 mb-10 text-lg">
            Paste a GitHub repository URL. CodeMap parses every source file, builds a dependency graph, and ranks each file by centrality using PageRank.
          </p>

          <form onSubmit={submit} className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Github className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://github.com/owner/repo"
                disabled={loading}
                className="w-full pl-11 pr-4 py-3.5 rounded-lg bg-[#12181a] border border-white/10 text-white placeholder-slate-500 font-mono text-sm focus:outline-none focus:border-teal-500/60 focus:ring-1 focus:ring-teal-500/30 transition"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !url.trim()}
              className="px-6 py-3.5 rounded-lg bg-teal-500 hover:bg-teal-400 disabled:opacity-40 disabled:cursor-not-allowed text-[#0b0f10] font-semibold text-sm flex items-center justify-center gap-2 transition"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
              {loading ? "Analyzing..." : "Analyze"}
            </button>
          </form>

          {error && (
            <div className="mt-4 flex items-center justify-center gap-2 text-rose-400 text-sm">
              <AlertCircle className="w-4 h-4" />
              <span className="font-mono">{error}</span>
            </div>
          )}
        </div>

        {history.length > 0 && (
          <div className="w-full max-w-2xl mt-16">
            <div className="flex items-center gap-2 text-slate-400 text-sm mb-3">
              <Clock className="w-4 h-4" />
              <span>Previously analyzed</span>
            </div>
            <div className="space-y-2">
              {history.map((repo) => (
                <button
                  key={repo.id}
                  onClick={() => onOpen(repo.id)}
                  className="w-full flex items-center gap-3 px-4 py-3 rounded-lg bg-[#12181a] border border-white/5 hover:border-teal-500/40 hover:bg-[#161e20] transition text-left group"
                >
                  <FileCode2 className="w-4 h-4 text-slate-500 group-hover:text-teal-400 transition shrink-0" />
                  <span className="font-mono text-sm text-slate-200 truncate flex-1">{shortUrl(repo.github_url)}</span>
                  <StatusBadge status={repo.status} />
                </button>
              ))}
            </div>
          </div>
        )}
      </main>

      <footer className="border-t border-white/5 py-5 text-center text-xs text-slate-600 font-mono">
        CodeMap · dependency-graph centrality ranking
      </footer>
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
        // Step 1: analyze-repo already completed before we got here (repo record created).
        // Poll until status is complete, then run build-graph.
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

        // Step 2: files parsed.
        setStepIdx(1);
        await new Promise((r) => setTimeout(r, 400));

        // Step 3: build graph.
        setStepIdx(2);
        await buildGraph(repoId);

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
    <div className="min-h-screen bg-[#0b0f10] text-slate-200 flex flex-col">
      <header className="border-b border-white/5">
        <div className="max-w-5xl mx-auto px-6 py-5 flex items-center gap-2.5">
          <Network className="w-6 h-6 text-teal-400" />
          <span className="font-mono text-lg font-semibold tracking-tight text-white">CodeMap</span>
        </div>
      </header>
      <main className="flex-1 flex flex-col items-center justify-center px-6">
        <div className="w-full max-w-md">
          <p className="text-center font-mono text-sm text-slate-400 mb-8 truncate">{shortUrl(url)}</p>
          <div className="space-y-4">
            {LOADING_STEPS.map((step, i) => {
              const state = i < stepIdx ? "done" : i === stepIdx ? "active" : "pending";
              return (
                <div key={step} className="flex items-center gap-3">
                  <div className="w-6 h-6 flex items-center justify-center shrink-0">
                    {state === "done" ? (
                      <div className="w-2.5 h-2.5 rounded-full bg-teal-400" />
                    ) : state === "active" ? (
                      <Loader2 className="w-5 h-5 text-teal-400 animate-spin" />
                    ) : (
                      <div className="w-2.5 h-2.5 rounded-full border border-slate-600" />
                    )}
                  </div>
                  <span
                    className={`font-mono text-sm ${
                      state === "active" ? "text-teal-300" : state === "done" ? "text-slate-500" : "text-slate-600"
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
              <button onClick={onHome} className="text-teal-400 hover:text-teal-300 text-sm font-mono">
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
  const [repo, setRepo] = useState<Repo | null>(null);
  const [files, setFiles] = useState<FileRow[]>([]);
  const [sortKey, setSortKey] = useState<SortKey>("centrality_score");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [r, f] = await Promise.all([fetchRepo(repoId), fetchFiles(repoId)]);
        if (cancelled) return;
        setRepo(r);
        setFiles(f);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load results");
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
    if (key !== sortKey) return <ArrowUpDown className="w-3.5 h-3.5 text-slate-600" />;
    return sortDir === "asc" ? <ArrowUp className="w-3.5 h-3.5 text-teal-400" /> : <ArrowDown className="w-3.5 h-3.5 text-teal-400" />;
  };

  return (
    <div className="min-h-screen bg-[#0b0f10] text-slate-200 flex flex-col">
      <header className="border-b border-white/5">
        <div className="max-w-6xl mx-auto px-6 py-5 flex items-center gap-2.5">
          <Network className="w-6 h-6 text-teal-400" />
          <span className="font-mono text-lg font-semibold tracking-tight text-white">CodeMap</span>
          <button onClick={onHome} className="ml-auto flex items-center gap-1.5 text-sm text-slate-400 hover:text-teal-400 transition font-mono">
            <ChevronLeft className="w-4 h-4" />
            New analysis
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl mx-auto w-full px-6 py-8">
        {loading ? (
          <div className="flex items-center justify-center py-32">
            <Loader2 className="w-6 h-6 text-teal-400 animate-spin" />
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center py-32 gap-3">
            <AlertCircle className="w-6 h-6 text-rose-400" />
            <p className="font-mono text-sm text-rose-400">{error}</p>
            <button onClick={onHome} className="text-teal-400 hover:text-teal-300 text-sm font-mono mt-2">
              Back to home
            </button>
          </div>
        ) : (
          <>
            <div className="mb-8">
              <div className="flex items-center gap-2 text-slate-400 text-sm mb-1.5">
                <Github className="w-4 h-4" />
                <span className="font-mono">{repo ? shortUrl(repo.github_url) : ""}</span>
                {repo && <StatusBadge status={repo.status} />}
              </div>
              <h1 className="text-2xl font-semibold text-white tracking-tight">
                {files.length} files ranked by centrality
              </h1>
            </div>

            {files.length === 0 ? (
              <div className="text-center py-32 text-slate-500 font-mono text-sm">
                No supported source files found in this repository.
              </div>
            ) : (
              <div className="rounded-xl border border-white/5 overflow-hidden bg-[#0e1416]">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-white/5 bg-[#12181a]">
                        <th className="text-left">
                          <button onClick={() => toggleSort("filepath")} className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-slate-400 hover:text-teal-300 transition">
                            File Path {sortIcon("filepath")}
                          </button>
                        </th>
                        <th className="text-right">
                          <button onClick={() => toggleSort("centrality_score")} className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-slate-400 hover:text-teal-300 transition ml-auto">
                            Centrality {sortIcon("centrality_score")}
                          </button>
                        </th>
                        <th className="text-right">
                          <button onClick={() => toggleSort("in_degree")} className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-slate-400 hover:text-teal-300 transition ml-auto">
                            Files Depending On This {sortIcon("in_degree")}
                          </button>
                        </th>
                        <th className="text-right">
                          <button onClick={() => toggleSort("out_degree")} className="flex items-center gap-1.5 px-4 py-3 text-xs font-mono uppercase tracking-wider text-slate-400 hover:text-teal-300 transition ml-auto">
                            Files This Depends On {sortIcon("out_degree")}
                          </button>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sorted.map((f) => (
                        <tr key={f.id} className="border-b border-white/5 last:border-0 hover:bg-[#131a1c] transition">
                          <td className="px-4 py-3 font-mono text-sm text-slate-200">
                            <div className="flex items-center gap-2.5">
                              <FileCode2 className="w-4 h-4 text-slate-600 shrink-0" />
                              <span className="truncate">{f.filepath}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <div className="w-16 h-1.5 rounded-full bg-white/5 overflow-hidden">
                                <div
                                  className="h-full bg-teal-400 rounded-full"
                                  style={{ width: `${(f.centrality_score / maxScore) * 100}%` }}
                                />
                              </div>
                              <span className="font-mono text-sm text-teal-300 w-16 text-right">{f.centrality_score.toFixed(4)}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-sm text-slate-300">{f.in_degree}</td>
                          <td className="px-4 py-3 text-right font-mono text-sm text-slate-300">{f.out_degree}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
