import { useEffect, useMemo, useState, useCallback } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
  type NodeMouseHandler,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import dagre from "@dagrejs/dagre";
import { Loader2, AlertCircle, Maximize2 } from "lucide-react";
import { fetchFiles, fetchGraphEdges, type FileRow, type GraphEdge } from "@/lib/supabase";

const MAX_NODES = 100;
const NODE_SIZE_MIN = 28;
const NODE_SIZE_MAX = 64;

function basename(filepath: string): string {
  const parts = filepath.split("/");
  return parts[parts.length - 1] || filepath;
}

// Teal color ramp: low centrality = dim gray-teal, high = bright teal-400
function nodeColor(score: number, maxScore: number): string {
  const t = maxScore > 0 ? Math.min(score / maxScore, 1) : 0;
  // Interpolate from #2d3f3f (dim) to #2dd4bf (teal-400)
  const lerp = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);
  const r = lerp(45, 45);
  const g = lerp(63, 212);
  const b = lerp(63, 191);
  return `rgb(${r}, ${g}, ${b})`;
}

function nodeSize(score: number, maxScore: number): number {
  const t = maxScore > 0 ? Math.min(score / maxScore, 1) : 0.2;
  return NODE_SIZE_MIN + (NODE_SIZE_MAX - NODE_SIZE_MIN) * t;
}

interface GraphData {
  files: FileRow[];
  edges: GraphEdge[];
}

function layoutGraph(
  files: FileRow[],
  edges: GraphEdge[],
  selectedId: string | null
): { nodes: Node[]; edges: Edge[] } {
  const maxScore = Math.max(...files.map((f) => f.centrality_score), 0.0001);

  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", ranksep: 80, nodesep: 30, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));

  const fileIds = new Set(files.map((f) => f.id));
  for (const f of files) {
    const size = nodeSize(f.centrality_score, maxScore);
    g.setNode(f.id, { width: size, height: size });
  }
  for (const e of edges) {
    if (fileIds.has(e.source) && fileIds.has(e.target)) {
      g.setEdge(e.source, e.target);
    }
  }

  dagre.layout(g);

  const nodes: Node[] = files.map((f) => {
    const pos = g.node(f.id);
    const size = nodeSize(f.centrality_score, maxScore);
    const color = nodeColor(f.centrality_score, maxScore);
    return {
      id: f.id,
      type: "default",
      position: pos ? { x: pos.x - size / 2, y: pos.y - size / 2 } : { x: 0, y: 0 },
      data: {
        label: basename(f.filepath),
        filepath: f.filepath,
        centrality: f.centrality_score,
        inDegree: f.in_degree,
        outDegree: f.out_degree,
        size,
        color,
      },
      style: {
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: "50%",
        background: color,
        border: `2px solid ${selectedId === f.id ? "#fff" : "rgba(255,255,255,0.15)"}`,
        fontSize: `${Math.max(8, Math.min(11, size / 4))}px`,
        color: "#0b0f10",
        fontWeight: 600,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        fontFamily: "monospace",
        cursor: "pointer",
        transition: "opacity 0.2s, border-color 0.2s",
      },
    };
  });

  const edgeSet = new Set<string>();
  const flowEdges: Edge[] = edges
    .filter((e) => fileIds.has(e.source) && fileIds.has(e.target))
    .filter((e) => {
      const key = `${e.source}-${e.target}`;
      if (edgeSet.has(key)) return false;
      edgeSet.add(key);
      return true;
    })
    .map((e) => ({
      id: `${e.source}-${e.target}`,
      source: e.source,
      target: e.target,
      type: "default",
      style: { stroke: "rgba(45,212,191,0.25)", strokeWidth: 1.5 },
      markerEnd: { type: "arrowclosed" as const, color: "rgba(45,212,191,0.25)" },
    }));

  return { nodes, edges: flowEdges };
}

function GraphCanvas({ files, edges }: { files: FileRow[]; edges: GraphEdge[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredNode, setHoveredNode] = useState<Node | null>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const { fitView } = useReactFlow();

  // Compute neighbor sets for highlighting
  const { outNeighbors, inNeighbors } = useMemo(() => {
    const outN = new Map<string, Set<string>>();
    const inN = new Map<string, Set<string>>();
    for (const e of edges) {
      if (!outN.has(e.source)) outN.set(e.source, new Set());
      outN.get(e.source)!.add(e.target);
      if (!inN.has(e.target)) inN.set(e.target, new Set());
      inN.get(e.target)!.add(e.source);
    }
    return { outNeighbors: outN, inNeighbors: inN };
  }, [edges]);

  const { initialNodes, initialEdges } = useMemo(
    () => layoutGraph(files, edges, null),
    [files, edges]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [flowEdges, setFlowEdges, onEdgesChange] = useEdgesState(initialEdges);

  // Re-layout when data changes
  useEffect(() => {
    const { nodes: laidNodes, edges: laidEdges } = layoutGraph(files, edges, selectedId);
    setNodes(laidNodes);
    setFlowEdges(laidEdges);
    setTimeout(() => fitView({ padding: 0.15, duration: 300 }), 50);
  }, [files, edges]); // eslint-disable-line react-hooks/exhaustive-deps

  // Apply highlight when selection changes
  useEffect(() => {
    if (!selectedId) {
      setNodes((nds) =>
        nds.map((n) => ({
          ...n,
          style: {
            ...n.style,
            opacity: 1,
            borderColor: "rgba(255,255,255,0.15)",
          },
        }))
      );
      setFlowEdges((eds) =>
        eds.map((e) => ({
          ...e,
          style: { stroke: "rgba(45,212,191,0.25)", strokeWidth: 1.5 },
          animated: false,
        }))
      );
      return;
    }

    const outSet = outNeighbors.get(selectedId) || new Set<string>();
    const inSet = inNeighbors.get(selectedId) || new Set<string>();
    const relevant = new Set([selectedId, ...outSet, ...inSet]);

    setNodes((nds) =>
      nds.map((n) => {
        const isSelected = n.id === selectedId;
        const isOut = outSet.has(n.id);
        const isIn = inSet.has(n.id);
        const isRelevant = isSelected || isOut || isIn;
        return {
          ...n,
          style: {
            ...n.style,
            opacity: isRelevant ? 1 : 0.2,
            borderColor: isSelected ? "#fff" : isOut ? "#f59e0b" : isIn ? "#a78bfa" : "rgba(255,255,255,0.15)",
            borderWidth: isRelevant ? "2px" : "1px",
          },
        };
      })
    );

    setFlowEdges((eds) =>
      eds.map((e) => {
        if (e.source === selectedId) {
          // outgoing: amber
          return { ...e, style: { stroke: "#f59e0b", strokeWidth: 2.5 }, animated: true };
        }
        if (e.target === selectedId) {
          // incoming: violet
          return { ...e, style: { stroke: "#a78bfa", strokeWidth: 2.5 }, animated: true };
        }
        return { ...e, style: { stroke: "rgba(45,212,191,0.08)", strokeWidth: 1 }, animated: false };
      })
    );
  }, [selectedId, outNeighbors, inNeighbors, setNodes, setFlowEdges]);

  const onNodeClick: NodeMouseHandler = useCallback(
    (_e, node) => {
      setSelectedId((prev) => (prev === node.id ? null : node.id));
    },
    []
  );

  const onPaneClick = useCallback(() => setSelectedId(null), []);

  const onNodeMouseEnter: NodeMouseHandler = useCallback((_e, node) => {
    setHoveredNode(node);
  }, []);
  const onNodeMouseLeave = useCallback(() => setHoveredNode(null), []);

  const onMouseMove = useCallback((e: React.MouseEvent) => {
    setMousePos({ x: e.clientX, y: e.clientY });
  }, []);

  const handleResetView = useCallback(() => {
    setSelectedId(null);
    fitView({ padding: 0.15, duration: 300 });
  }, [fitView]);

  return (
    <div className="relative w-full h-full" onMouseMove={onMouseMove}>
      <ReactFlow
        nodes={nodes}
        edges={flowEdges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        onNodeMouseEnter={onNodeMouseEnter}
        onNodeMouseLeave={onNodeMouseLeave}
        fitView
        fitViewOptions={{ padding: 0.15 }}
        minZoom={0.1}
        maxZoom={3}
        proOptions={{ hideAttribution: true }}
        style={{ background: "#0b0f10" }}
      >
        <Background color="rgba(45,212,191,0.06)" gap={24} size={1.5} />
        <Controls
          showInteractive={false}
          style={{ background: "#12181a", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "8px" }}
        />
      </ReactFlow>

      {/* Reset view button */}
      <button
        onClick={handleResetView}
        className="absolute top-3 right-3 z-10 flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#12181a] border border-white/10 text-slate-300 hover:text-teal-400 hover:border-teal-500/40 text-xs font-mono transition"
      >
        <Maximize2 className="w-3.5 h-3.5" />
        Reset view
      </button>

      {/* Legend */}
      <div className="absolute bottom-3 left-3 z-10 flex flex-col gap-1.5 px-3 py-2.5 rounded-lg bg-[#12181a]/90 border border-white/10 text-xs font-mono">
        <div className="flex items-center gap-2 text-slate-400">
          <span className="w-3 h-0.5 bg-amber-500" /> Dependencies (imports)
        </div>
        <div className="flex items-center gap-2 text-slate-400">
          <span className="w-3 h-0.5 bg-violet-400" /> Dependents (imported by)
        </div>
      </div>

      {/* Tooltip */}
      {hoveredNode && (
        <div
          className="fixed z-50 pointer-events-none px-3 py-2 rounded-lg bg-[#12181a] border border-white/10 text-xs font-mono shadow-xl"
          style={{ left: mousePos.x + 14, top: mousePos.y + 14 }}
        >
          <div className="text-teal-300 mb-1 truncate max-w-[280px]">
            {hoveredNode.data.filepath as string}
          </div>
          <div className="text-slate-400 space-y-0.5">
            <div>centrality: <span className="text-slate-200">{(hoveredNode.data.centrality as number).toFixed(4)}</span></div>
            <div>in-degree: <span className="text-slate-200">{hoveredNode.data.inDegree as number}</span> · out-degree: <span className="text-slate-200">{hoveredNode.data.outDegree as number}</span></div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function GraphTab({ repoId }: { repoId: string }) {
  const [data, setData] = useState<GraphData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [files, edges] = await Promise.all([fetchFiles(repoId), fetchGraphEdges(repoId)]);
        if (cancelled) return;
        setData({ files, edges });
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load graph");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [repoId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="w-6 h-6 text-teal-400 animate-spin" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-32 gap-3">
        <AlertCircle className="w-6 h-6 text-rose-400" />
        <p className="font-mono text-sm text-rose-400">{error}</p>
      </div>
    );
  }

  if (!data || data.files.length === 0) {
    return (
      <div className="text-center py-32 text-slate-500 font-mono text-sm">
        No files found for this repository.
      </div>
    );
  }

  // Filter to top 100 by centrality if too many
  const sortedFiles = [...data.files].sort((a, b) => b.centrality_score - a.centrality_score);
  const truncated = sortedFiles.length > MAX_NODES;
  const displayFiles = truncated ? sortedFiles.slice(0, MAX_NODES) : sortedFiles;
  const displayFileIds = new Set(displayFiles.map((f) => f.id));
  const displayEdges = data.edges.filter((e) => displayFileIds.has(e.source) && displayFileIds.has(e.target));

  if (displayEdges.length === 0) {
    return (
      <div className="text-center py-32 text-slate-500 font-mono text-sm">
        No internal dependency edges detected in this repository.
      </div>
    );
  }

  return (
    <div className="flex flex-col h-[calc(100vh-220px)] min-h-[400px]">
      {truncated && (
        <div className="mb-3 px-4 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-mono">
          This repository has {sortedFiles.length} files — showing the top {MAX_NODES} by centrality for readability
        </div>
      )}
      <div className="flex-1 rounded-xl border border-white/5 overflow-hidden bg-[#0b0f10]">
        <ReactFlowProvider>
          <GraphCanvas files={displayFiles} edges={displayEdges} />
        </ReactFlowProvider>
      </div>
    </div>
  );
}
