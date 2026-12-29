/**
 * 画境 AI 画布 4.0 新内核 React 界面（绞杀者模式 `canvasEngine=next`）。
 * 保持与既有工作台/冒烟测试相同的语义容器（.canvas-app / .app-topbar / .project-picker select）。
 */

import { useEffect, useMemo, useState } from "react";
import { Background, Controls, Handle, MiniMap, Position, ReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./canvas-next.css";

function CanvasNodeCard({ data }) {
  const node = data.node;
  const kindLabels = {
    task: "生图任务",
    image: "参考图",
    result: "生成结果",
    text: "文本",
    text_result: "文字结果",
    compare: "对比节点",
    file: "文件",
    group: "分组"
  };

  return (
    <div className={`canvas-next-node ${node.kind === "task" ? "task-card" : ""}`} data-node-kind={node.kind}>
      <Handle type="target" position={Position.Left} />
      <div className="canvas-next-node__head">
        <span>{node.title || node.name || kindLabels[node.kind] || node.kind}</span>
        <span className="canvas-next-node__badge">{node.providerId || node.lastProviderId || kindLabels[node.kind] || node.kind}</span>
      </div>
      {node.kind === "task" && (
        <div className="canvas-next-meta">
          <div>状态：{node.status || "idle"} {node.aspectRatio ? `· ${node.aspectRatio}` : ""}</div>
          {node.prompt && <div style={{ marginTop: 4 }}>{String(node.prompt).slice(0, 80)}</div>}
        </div>
      )}
      {(node.kind === "text" || node.kind === "text_result") && node.text && (
        <div className="canvas-next-meta">{String(node.text).slice(0, 120)}</div>
      )}
      {node.kind === "result" && (
        <div className="canvas-next-meta">
          资产：{node.assetId || "缺失"}
          {node.executionDurationMs ? ` · ${(node.executionDurationMs / 1000).toFixed(1)}s` : ""}
        </div>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const NODE_TYPES = Object.freeze({
  huajingNode: CanvasNodeCard
});

export function CanvasNextApp({ store }) {
  const [snap, setSnap] = useState(() => store.getState());

  useEffect(() => {
    const unsub = store.subscribe(setSnap);
    void store.init();
    return unsub;
  }, [store]);

  useEffect(() => {
    function onKeyDown(event) {
      if (event.target && ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) void store.redo();
        else void store.undo();
      } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        void store.arrangeSelection({ mode: "grid" });
      } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === ".") {
        event.preventDefault();
        store.setSnapEnabled(!store.getState().snapEnabled);
      }
    }
    globalThis.addEventListener?.("keydown", onKeyDown);
    return () => globalThis.removeEventListener?.("keydown", onKeyDown);
  }, [store]);

  const rfNodes = useMemo(() => {
    const nodes = snap.activeProject?.graph?.nodes || [];
    const selectedSet = new Set(snap.selectedNodeIds);
    return nodes.map((node) => ({
      id: node.id,
      type: "huajingNode",
      position: node.position || { x: 0, y: 0 },
      selected: selectedSet.has(node.id),
      draggable: store.plugins.compare.isNodeDraggable(node.id),
      data: { node }
    }));
  }, [snap.activeProject, snap.selectedNodeIds, store]);

  const rfEdges = useMemo(() => {
    const edges = snap.activeProject?.graph?.edges || [];
    return edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target
    }));
  }, [snap.activeProject]);

  return (
    <div className="canvas-app" data-canvas-engine="next">
      <header className="app-topbar">
        <div className="canvas-next-toolbar">
          <div className="project-picker">
            <select
              aria-label="切换画布项目"
              value={snap.activeProjectId || ""}
              onChange={(e) => void store.selectProject(e.target.value)}
            >
              {snap.projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name || "未命名画布"}</option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="canvas-next-btn"
            onClick={() => void store.createProject(`画布 ${snap.projects.length + 1}`)}
          >
            新建画布
          </button>
          <button
            type="button"
            className="canvas-next-btn"
            onClick={() => void store.addNode({ kind: "task", title: "新任务", prompt: "", status: "idle", aspectRatio: "1:1" })}
          >
            + 任务节点
          </button>
          <button
            type="button"
            className="canvas-next-btn"
            disabled={snap.selectedNodeIds.length < 2}
            onClick={() => void store.arrangeSelection({ mode: "grid" })}
          >
            智能网格
          </button>
          <button
            type="button"
            className="canvas-next-btn"
            disabled={!snap.canUndo}
            onClick={() => void store.undo()}
          >
            撤销
          </button>
          <button
            type="button"
            className="canvas-next-btn"
            disabled={!snap.canRedo}
            onClick={() => void store.redo()}
          >
            重做
          </button>
        </div>
        <div className="canvas-next-meta">
          画布内核 4.0 (next · 零外挂) · 节点 {snap.culling.total}（可视 {snap.culling.visibleCount}）· 吸附 {snap.snapEnabled ? "开" : "关"}
        </div>
      </header>
      <main className="canvas-next-stage">
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          fitView
          onNodeDragStop={(_ev, node) => {
            void store.updateNodePositions({ [node.id]: node.position });
          }}
          onConnect={(conn) => {
            if (conn.source && conn.target) void store.connectEdge({ source: conn.source, target: conn.target });
          }}
          onSelectionChange={({ nodes }) => {
            store.setSelection((nodes || []).map((n) => n.id));
          }}
          onMoveEnd={(_ev, vp) => {
            store.setViewport({ x: vp.x, y: vp.y, zoom: vp.zoom });
          }}
        >
          <Background gap={16} />
          <Controls />
          <MiniMap />
        </ReactFlow>
      </main>
    </div>
  );
}
