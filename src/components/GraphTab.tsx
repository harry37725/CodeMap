import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useEdgesState,
  useReactFlow,
  Background,
  type Node,
  type Edge,
  type NodeMouseHandler,
  type NodeTypes,
  Handle,
  Position,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type EdgeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import dagre from "@dagrejs/dagre";
import { Loader2, AlertCircle, FileCode2, Minus, Plus, Settings2, ArrowLeft, ArrowRight, LayoutGrid } from "lucide-react";
import { fetchFiles, fetchGraphEdges, type FileRow, type GraphEdge } from "@/lib/supabase";

// ─── Constants ────────────────────────────────────────────────────────────────
const MAX_NODES = 100;
const MAX_ORBIT_EACH_SIDE = 5;
const VIOLET = "#7C6FE0";
const ORANGE = "#E8623D";
const BG = "#F5EFE4";

// ─── Helpers ──────────────────────────────────────────────────────────────────
function basename(fp: string) {
  return fp.split("/").pop() || fp;
}

function dirpath(fp: string) {
  const parts = fp.split("/");
  return parts.length > 1 ? "./" + parts.slice(-2, -1)[0] : ".";
}

function padNum(n: number) {
  return String(n).padStart(2, "0");
}

// ─── Custom Node Types ────────────────────────────────────────────────────────

interface CardNodeData extends Record<string, unknown> {
  filepath: string;
  centrality: number;
  inDegree: number;
  outDegree: number;
  accentColor: string;
  badge?: string;
  isCenter?: boolean;
  orbitCount?: number;
  onClick?: (id: string) => void;
  nodeId?: string;
}

function FileCardNode({ data }: { data: CardNodeData }) {
  const name = basename(data.filepath);
  const dir = dirpath(data.filepath);

  return (
    <div
      onClick={() => data.onClick?.(data.nodeId!)}
      className="relative cursor-pointer select-none"
      style={{
        width: data.isCenter ? 160 : 140,
        background: "#fff",
        borderRadius: 14,
        border: `1.5px solid ${data.isCenter ? ORANGE : "rgba(0,0,0,0.09)"}`,
        boxShadow: data.isCenter
          ? `0 4px 24px rgba(232,98,61,0.18), 0 1px 4px rgba(0,0,0,0.08)`
          : "0 2px 12px rgba(0,0,0,0.07), 0 1px 3px rgba(0,0,0,0.05)",
        padding: "10px 10px 10px 10px",
        fontFamily: "monospace",
        transition: "box-shadow 0.2s, transform 0.2s",
      }}
    >
      <Handle type="target" position={Position.Left} style={{ opacity: 0 }} />
      <Handle type="source" position={Position.Right} style={{ opacity: 0 }} />

      {/* Badge top-right */}
      {data.badge && (
        <div
          style={{
            position: "absolute",
            top: -8,
            right: -8,
            background: data.isCenter ? ORANGE : "#e8e4f8",
            color: data.isCenter ? "#fff" : VIOLET,
            fontSize: 10,
            fontWeight: 700,
            borderRadius: 6,
            padding: "1px 6px",
            letterSpacing: "0.03em",
            border: "1.5px solid #fff",
          }}
        >
          {data.badge}
        </div>
      )}

      {/* "YOU ARE HERE" pill above name */}
      {data.isCenter && (
        <div
          style={{
            display: "inline-block",
            background: "#e8f8f0",
            color: "#2c9e6e",
            fontSize: 8,
            fontWeight: 700,
            borderRadius: 20,
            padding: "2px 8px",
            letterSpacing: "0.08em",
            marginBottom: 6,
            border: "1px solid #b6e8d0",
          }}
        >
          YOU ARE HERE
        </div>
      )}

      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        {/* Accent icon square */}
        <div
          style={{
            width: 30,
            height: 30,
            borderRadius: 8,
            background: data.accentColor,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <FileCode2 size={14} color="#fff" />
        </div>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: data.isCenter ? 13 : 11,
              fontWeight: 700,
              color: "#1a1a1a",
              lineHeight: 1.3,
              wordBreak: "break-all",
            }}
          >
            {name}
          </div>
          <div style={{ fontSize: 9, color: "#999", marginTop: 2 }}>{dir}</div>
        </div>
      </div>

      {data.isCenter && data.orbitCount !== undefined && (
        <div style={{ fontSize: 9, color: "#aaa", marginTop: 6, textAlign: "center" }}>
          {data.orbitCount} orbiting files
        </div>
      )}
    </div>
  );
}

// Overview node — slightly smaller, same card style
function OverviewCardNode({ data }: { data: CardNodeData }) {
  return (
    <div
      onClick={() => data.onClick?.(data.nodeId!)}
      className="cursor-pointer select-none"
      style={{
        width: 120,
        background: "#fff",
        borderRadius: 10,
        border: "1.5px solid rgba(0,0,0,0.08)",
        boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
        padding: "7px 8px",
        fontFamily: "monospace",
        transition: "box-shadow 0.15s, border-color 0.15s",
      }}
    >
      <Handle type="target" position={Position.Left} style={{ opacity: 0 }} />
      <Handle type="source" position={Position.Right} style={{ opacity: 0 }} />
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <div
          style={{
            width: 22,
            height: 22,
            borderRadius: 6,
            background: data.accentColor,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <FileCode2 size={11} color="#fff" />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 9, fontWeight: 700, color: "#1a1a1a", wordBreak: "break-all", lineHeight: 1.3 }}>
            {basename(data.filepath)}
          </div>
          <div style={{ fontSize: 8, color: "#bbb", marginTop: 1 }}>{dirpath(data.filepath)}</div>
        </div>
      </div>
    </div>
  );
}

const nodeTypes: NodeTypes = {
  fileCard: FileCardNode as unknown as NodeTypes["fileCard"],
  overviewCard: OverviewCardNode as unknown as NodeTypes["overviewCard"],
};

// ─── Custom Edge Types ────────────────────────────────────────────────────────

interface LabeledEdgeData extends Record<string, unknown> {
  label?: string;
  color: string;
  side: "left" | "right" | "none";
}

function LabeledEdge({
  id, sourceX, sourceY, targetX, targetY,
  sourcePosition, targetPosition, data,
}: EdgeProps) {
  const eData = data as LabeledEdgeData;
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX, sourceY, sourcePosition,
    targetX, targetY, targetPosition,
  });
  const showLabel = eData?.label && eData.side !== "none";

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{ stroke: eData?.color || "#ccc", strokeWidth: 2, strokeOpacity: 0.85 }}
        markerEnd={`url(#arrow-${eData?.color?.replace("#", "")})`}
      />
      {showLabel && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: "none",
              zIndex: 10,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                background: eData.color === VIOLET ? "#ede9fc" : "#fdf0ec",
                color: eData.color,
                fontSize: 9,
                fontWeight: 600,
                borderRadius: 20,
                padding: "3px 9px",
                border: `1px solid ${eData.color}33`,
                whiteSpace: "nowrap",
                fontFamily: "monospace",
              }}
            >
              {eData.side === "left" ? (
                <ArrowRight size={9} />
              ) : (
                <ArrowLeft size={9} />
              )}
              {eData.label}
            </div>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const edgeTypes = { labeled: LabeledEdge };

// ─── Color by centrality ──────────────────────────────────────────────────────
function accentColor(score: number, maxScore: number): string {
  const t = maxScore > 0 ? Math.min(score / maxScore, 1) : 0.3;
  // Lerp from muted slate (#8a9db0) → teal (#2C8C7A) based on centrality
  const r = Math.round(138 + (44 - 138) * t);
  const g = Math.round(157 + (140 - 157) * t);
  const b = Math.round(176 + (122 - 176) * t);
  return `rgb(${r},${g},${b})`;
}

// ─── Overview Layout ──────────────────────────────────────────────────────────
function buildOverviewGraph(
  files: FileRow[],
  edges: GraphEdge[],
  onNodeClick: (id: string) => void
): { nodes: Node[]; edges: Edge[] } {
  const maxScore = Math.max(...files.map((f) => f.centrality_score), 0.0001);
  const fileIds = new Set(files.map((f) => f.id));

  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", ranksep: 100, nodesep: 40, marginx: 30, marginy: 30 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const f of files) g.setNode(f.id, { width: 130, height: 50 });
  for (const e of edges) {
    if (fileIds.has(e.source) && fileIds.has(e.target)) g.setEdge(e.source, e.target);
  }
  dagre.layout(g);

  const nodes: Node[] = files.map((f) => {
    const pos = g.node(f.id);
    return {
      id: f.id,
      type: "overviewCard",
      position: pos ? { x: pos.x - 60, y: pos.y - 25 } : { x: 0, y: 0 },
      data: {
        filepath: f.filepath,
        centrality: f.centrality_score,
        inDegree: f.in_degree,
        outDegree: f.out_degree,
        accentColor: accentColor(f.centrality_score, maxScore),
        nodeId: f.id,
        onClick: onNodeClick,
      },
    };
  });

  const seen = new Set<string>();
  const flowEdges: Edge[] = edges
    .filter((e) => fileIds.has(e.source) && fileIds.has(e.target))
    .filter((e) => {
      const k = `${e.source}-${e.target}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .map((e) => ({
      id: `ov-${e.source}-${e.target}`,
      source: e.source,
      target: e.target,
      type: "default",
      style: { stroke: "rgba(124,111,224,0.28)", strokeWidth: 1.5 },
      markerEnd: { type: "arrowclosed" as const, color: "rgba(124,111,224,0.28)" },
    }));

  return { nodes, edges: flowEdges };
}

// ─── Orbit Layout ─────────────────────────────────────────────────────────────
const CENTER_X = 500;
const CENTER_Y = 300;
const ORBIT_R1 = 210;

function buildOrbitGraph(
  centerId: string,
  files: FileRow[],
  edges: GraphEdge[],
  onNodeClick: (id: string) => void
): { nodes: Node[]; edges: Edge[] } {
  const fileMap = new Map(files.map((f) => [f.id, f]));
  const center = fileMap.get(centerId);
  if (!center) return { nodes: [], edges: [] };
  const maxScore = Math.max(...files.map((f) => f.centrality_score), 0.0001);
  const centerName = basename(center.filepath);

  // imports: edges where center is source → left side (violet)
  const importIds = edges
    .filter((e) => e.source === centerId && fileMap.has(e.target))
    .map((e) => e.target)
    .filter((id) => id !== centerId);

  // dependents: edges where center is target → right side (orange)
  const dependentIds = edges
    .filter((e) => e.target === centerId && fileMap.has(e.source))
    .map((e) => e.source)
    .filter((id) => id !== centerId);

  // Sort by centrality descending
  const sortedImports = [...new Set(importIds)]
    .map((id) => fileMap.get(id)!)
    .filter(Boolean)
    .sort((a, b) => b.centrality_score - a.centrality_score);

  const sortedDependents = [...new Set(dependentIds)]
    .map((id) => fileMap.get(id)!)
    .filter(Boolean)
    .sort((a, b) => b.centrality_score - a.centrality_score);

  const visibleImports = sortedImports.slice(0, MAX_ORBIT_EACH_SIDE);
  const visibleDependents = sortedDependents.slice(0, MAX_ORBIT_EACH_SIDE);
  const hiddenImports = sortedImports.length - visibleImports.length;
  const hiddenDependents = sortedDependents.length - visibleDependents.length;

  const totalOrbiting = sortedImports.length + sortedDependents.length;

  const nodes: Node[] = [];
  const flowEdges: Edge[] = [];

  // Center node
  nodes.push({
    id: centerId,
    type: "fileCard",
    position: { x: CENTER_X - 80, y: CENTER_Y - 60 },
    data: {
      filepath: center.filepath,
      centrality: center.centrality_score,
      inDegree: center.in_degree,
      outDegree: center.out_degree,
      accentColor: ORANGE,
      isCenter: true,
      orbitCount: totalOrbiting,
      nodeId: centerId,
      onClick: onNodeClick,
    },
    zIndex: 10,
  });

  // Left side: imports (files center depends on)
  const leftCount = visibleImports.length + (hiddenImports > 0 ? 1 : 0);
  const leftSpacing = Math.min(110, 420 / Math.max(leftCount, 1));
  const leftStartY = CENTER_Y - ((leftCount - 1) * leftSpacing) / 2;

  visibleImports.forEach((f, i) => {
    const y = leftStartY + i * leftSpacing;
    const x = CENTER_X - ORBIT_R1 - 70;
    nodes.push({
      id: f.id,
      type: "fileCard",
      position: { x: x - 70, y: y - 50 },
      data: {
        filepath: f.filepath,
        centrality: f.centrality_score,
        inDegree: f.in_degree,
        outDegree: f.out_degree,
        accentColor: VIOLET,
        badge: padNum(i + 1),
        nodeId: f.id,
        onClick: onNodeClick,
      },
    });
    flowEdges.push({
      id: `imp-${f.id}`,
      source: f.id,
      target: centerId,
      type: "labeled",
      sourceHandle: null,
      targetHandle: null,
      data: {
        label: `Feeds into ${centerName}`,
        color: VIOLET,
        side: "left",
      } as LabeledEdgeData,
    });
  });

  // "+N more" stub node for imports
  if (hiddenImports > 0) {
    const stubId = `stub-import-more`;
    const y = leftStartY + visibleImports.length * leftSpacing;
    nodes.push({
      id: stubId,
      type: "overviewCard",
      position: { x: CENTER_X - ORBIT_R1 - 140, y: y - 20 },
      data: {
        filepath: `+${hiddenImports} more`,
        centrality: 0,
        inDegree: 0,
        outDegree: 0,
        accentColor: "#c0b8f0",
        nodeId: stubId,
        onClick: () => {},
      },
    });
  }

  // Right side: dependents (files that import center)
  const rightCount = visibleDependents.length + (hiddenDependents > 0 ? 1 : 0);
  const rightSpacing = Math.min(110, 420 / Math.max(rightCount, 1));
  const rightStartY = CENTER_Y - ((rightCount - 1) * rightSpacing) / 2;

  visibleDependents.forEach((f, i) => {
    const y = rightStartY + i * rightSpacing;
    const x = CENTER_X + ORBIT_R1;
    nodes.push({
      id: f.id,
      type: "fileCard",
      position: { x: x + 20, y: y - 50 },
      data: {
        filepath: f.filepath,
        centrality: f.centrality_score,
        inDegree: f.in_degree,
        outDegree: f.out_degree,
        accentColor: ORANGE,
        badge: padNum(i + 1),
        nodeId: f.id,
        onClick: onNodeClick,
      },
    });
    flowEdges.push({
      id: `dep-${f.id}`,
      source: centerId,
      target: f.id,
      type: "labeled",
      data: {
        label: `Uses ${centerName}`,
        color: ORANGE,
        side: "right",
      } as LabeledEdgeData,
    });
  });

  // "+N more" stub for dependents
  if (hiddenDependents > 0) {
    const stubId = `stub-dep-more`;
    const y = rightStartY + visibleDependents.length * rightSpacing;
    nodes.push({
      id: stubId,
      type: "overviewCard",
      position: { x: CENTER_X + ORBIT_R1 + 20, y: y - 20 },
      data: {
        filepath: `+${hiddenDependents} more`,
        centrality: 0,
        inDegree: 0,
        outDegree: 0,
        accentColor: "#f5c4b2",
        nodeId: stubId,
        onClick: () => {},
      },
    });
  }

  return { nodes, edges: flowEdges };
}

// ─── Orbit rings SVG overlay ──────────────────────────────────────────────────
function OrbitRings() {
  const rings = [ORBIT_R1 * 0.45, ORBIT_R1 * 0.72, ORBIT_R1 * 1.0, ORBIT_R1 * 1.32];
  return (
    <svg
      style={{
        position: "absolute",
        left: CENTER_X - ORBIT_R1 * 1.5,
        top: CENTER_Y - ORBIT_R1 * 1.5,
        width: ORBIT_R1 * 3,
        height: ORBIT_R1 * 3,
        pointerEvents: "none",
        zIndex: 0,
      }}
    >
      {rings.map((r, i) => (
        <circle
          key={i}
          cx={ORBIT_R1 * 1.5}
          cy={ORBIT_R1 * 1.5}
          r={r}
          fill="none"
          stroke="#d6c9b0"
          strokeWidth={1}
          strokeDasharray="6 5"
          opacity={0.5}
        />
      ))}
    </svg>
  );
}

// ─── SVG arrow markers ────────────────────────────────────────────────────────
function ArrowMarkers() {
  const colors = [VIOLET, ORANGE, "rgba(124,111,224,0.28)"];
  return (
    <svg style={{ position: "absolute", width: 0, height: 0 }}>
      <defs>
        {colors.map((c) => (
          <marker
            key={c}
            id={`arrow-${c.replace("#", "")}`}
            markerWidth="8"
            markerHeight="8"
            refX="6"
            refY="3"
            orient="auto"
          >
            <path d="M0,0 L0,6 L8,3 z" fill={c} />
          </marker>
        ))}
      </defs>
    </svg>
  );
}

// ─── Inner canvas ─────────────────────────────────────────────────────────────
function GraphCanvas({
  files,
  edges,
  truncatedCount,
}: {
  files: FileRow[];
  edges: GraphEdge[];
  truncatedCount: number;
}) {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(0.75);
  const { fitView, zoomIn, zoomOut, getZoom, setViewport } = useReactFlow();

  const focusedFile = useMemo(
    () => (focusedId ? files.find((f) => f.id === focusedId) : null),
    [focusedId, files]
  );

  const importCount = useMemo(() => {
    if (!focusedId) return 0;
    return edges.filter((e) => e.source === focusedId).length;
  }, [focusedId, edges]);

  const dependentCount = useMemo(() => {
    if (!focusedId) return 0;
    return edges.filter((e) => e.target === focusedId).length;
  }, [focusedId, edges]);

  const handleNodeClick = useCallback((id: string) => {
    setFocusedId((prev) => {
      if (prev === id) return id; // clicking center → stay (use back button)
      return id;
    });
  }, []);

  const handleBack = useCallback(() => {
    setFocusedId(null);
  }, []);

  // Build graph based on mode
  const { nodes: builtNodes, edges: builtEdges } = useMemo(() => {
    if (focusedId) {
      return buildOrbitGraph(focusedId, files, edges, handleNodeClick);
    }
    return buildOverviewGraph(files, edges, handleNodeClick);
  }, [focusedId, files, edges, handleNodeClick]);

  const [nodes, setNodes, onNodesChange] = useNodesState(builtNodes);
  const [flowEdges, setFlowEdges, onEdgesChange] = useEdgesState(builtEdges);

  useEffect(() => {
    setNodes(builtNodes);
    setFlowEdges(builtEdges);
    setTimeout(() => fitView({ padding: 0.18, duration: 350 }), 80);
  }, [builtNodes, builtEdges]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleZoomIn = () => { zoomIn({ duration: 200 }); setZoom(getZoom()); };
  const handleZoomOut = () => { zoomOut({ duration: 200 }); setZoom(getZoom()); };
  const handleFit = () => fitView({ padding: 0.18, duration: 300 });

  return (
    <div className="relative w-full h-full" style={{ background: BG }}>
      <ArrowMarkers />

      {/* Orbit rings — only in focused view */}
      {focusedId && (
        <div className="absolute inset-0 pointer-events-none" style={{ zIndex: 1 }}>
          <OrbitRings />
        </div>
      )}

      {/* Top-left header */}
      <div className="absolute top-4 left-4 z-20 pointer-events-none" style={{ maxWidth: 340 }}>
        {focusedFile ? (
          <>
            <div
              style={{
                fontFamily: "monospace",
                fontWeight: 700,
                fontSize: 13,
                color: "#1a1410",
                lineHeight: 1.4,
                wordBreak: "break-all",
              }}
            >
              {focusedFile.filepath}
            </div>
            <div style={{ fontStyle: "italic", fontSize: 11, color: "#9e8c78", marginTop: 2 }}>
              The bright center of this dependency garden
            </div>
          </>
        ) : (
          <>
            <div style={{ fontFamily: "monospace", fontWeight: 700, fontSize: 13, color: "#1a1410" }}>
              Dependency Overview
            </div>
            <div style={{ fontStyle: "italic", fontSize: 11, color: "#9e8c78", marginTop: 2 }}>
              Click any file to explore its connections
            </div>
            {truncatedCount > 0 && (
              <div
                style={{
                  marginTop: 6,
                  fontSize: 10,
                  color: "#b07a50",
                  background: "#fdf0e4",
                  border: "1px solid #e8c9a0",
                  borderRadius: 8,
                  padding: "3px 8px",
                  display: "inline-block",
                }}
              >
                Showing top {files.length} of {files.length + truncatedCount} files by centrality
              </div>
            )}
          </>
        )}
      </div>

      {/* Top-right pills */}
      {focusedFile && (
        <div className="absolute top-4 right-4 z-20 flex items-center gap-2 pointer-events-none">
          <div
            style={{
              background: "#ede9fc",
              color: VIOLET,
              fontSize: 11,
              fontWeight: 600,
              borderRadius: 20,
              padding: "4px 12px",
              border: `1px solid ${VIOLET}33`,
              fontFamily: "monospace",
            }}
          >
            {importCount} imports
          </div>
          <div
            style={{
              background: "#fdf0ec",
              color: ORANGE,
              fontSize: 11,
              fontWeight: 600,
              borderRadius: 20,
              padding: "4px 12px",
              border: `1px solid ${ORANGE}33`,
              fontFamily: "monospace",
            }}
          >
            {dependentCount} dependents
          </div>
        </div>
      )}

      <ReactFlow
        nodes={nodes}
        edges={flowEdges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.18 }}
        minZoom={0.08}
        maxZoom={2.5}
        proOptions={{ hideAttribution: true }}
        style={{ background: "transparent" }}
        onMoveEnd={() => setZoom(getZoom())}
      >
        <Background color="#d6c9b0" gap={28} size={1} style={{ opacity: 0.5 }} />
      </ReactFlow>

      {/* Bottom-left custom zoom controls */}
      <div
        className="absolute bottom-5 left-5 z-20 flex items-center gap-0 overflow-hidden"
        style={{
          background: "#fff",
          borderRadius: 30,
          border: "1.5px solid rgba(0,0,0,0.1)",
          boxShadow: "0 2px 10px rgba(0,0,0,0.08)",
        }}
      >
        <button
          onClick={handleZoomOut}
          className="flex items-center justify-center transition"
          style={{ width: 34, height: 34, color: "#666" }}
          onMouseOver={(e) => (e.currentTarget.style.background = "#f5f0e8")}
          onMouseOut={(e) => (e.currentTarget.style.background = "transparent")}
        >
          <Minus size={13} />
        </button>
        <button
          onClick={handleFit}
          className="flex items-center justify-center transition"
          style={{ width: 34, height: 34, color: "#666", borderLeft: "1px solid #eee", borderRight: "1px solid #eee" }}
          onMouseOver={(e) => (e.currentTarget.style.background = "#f5f0e8")}
          onMouseOut={(e) => (e.currentTarget.style.background = "transparent")}
        >
          <Settings2 size={13} />
        </button>
        <button
          onClick={handleZoomIn}
          className="flex items-center justify-center transition"
          style={{ width: 34, height: 34, color: "#666" }}
          onMouseOver={(e) => (e.currentTarget.style.background = "#f5f0e8")}
          onMouseOut={(e) => (e.currentTarget.style.background = "transparent")}
        >
          <Plus size={13} />
        </button>
      </div>

      {/* Back to overview button — only in focused view */}
      {focusedId && (
        <button
          onClick={handleBack}
          className="absolute bottom-5 right-5 z-20 flex items-center gap-2 transition"
          style={{
            background: "#fff",
            borderRadius: 20,
            border: "1.5px solid rgba(0,0,0,0.1)",
            boxShadow: "0 2px 10px rgba(0,0,0,0.07)",
            padding: "7px 14px",
            fontSize: 11,
            fontWeight: 600,
            color: "#555",
            fontFamily: "monospace",
            cursor: "pointer",
          }}
          onMouseOver={(e) => (e.currentTarget.style.borderColor = VIOLET)}
          onMouseOut={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.1)")}
        >
          <LayoutGrid size={13} />
          Back to overview
        </button>
      )}
    </div>
  );
}

// ─── Main export ──────────────────────────────────────────────────────────────
export default function GraphTab({ repoId }: { repoId: string }) {
  const [files, setFiles] = useState<FileRow[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [f, e] = await Promise.all([fetchFiles(repoId), fetchGraphEdges(repoId)]);
        if (cancelled) return;
        setFiles(f);
        setEdges(e);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load graph");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [repoId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: "#9e8c78" }} />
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

  if (files.length === 0) {
    return (
      <div className="text-center py-32 font-mono text-sm" style={{ color: "#9e8c78" }}>
        No files found for this repository.
      </div>
    );
  }

  const sortedFiles = [...files].sort((a, b) => b.centrality_score - a.centrality_score);
  const truncatedCount = Math.max(0, sortedFiles.length - MAX_NODES);
  const displayFiles = sortedFiles.slice(0, MAX_NODES);
  const displayFileIds = new Set(displayFiles.map((f) => f.id));
  const displayEdges = edges.filter((e) => displayFileIds.has(e.source) && displayFileIds.has(e.target));

  if (displayEdges.length === 0) {
    return (
      <div className="text-center py-32 font-mono text-sm" style={{ color: "#9e8c78" }}>
        No internal dependency edges detected in this repository.
      </div>
    );
  }

  return (
    <div
      className="rounded-xl overflow-hidden"
      style={{
        height: "calc(100vh - 220px)",
        minHeight: 460,
        border: "1.5px solid rgba(0,0,0,0.07)",
        boxShadow: "0 4px 24px rgba(0,0,0,0.06)",
      }}
    >
      <ReactFlowProvider>
        <GraphCanvas files={displayFiles} edges={displayEdges} truncatedCount={truncatedCount} />
      </ReactFlowProvider>
    </div>
  );
}
