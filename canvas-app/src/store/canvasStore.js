/**
 * 新画布内核状态库（P4 / 4.0.0-beta.2）。
 *
 * 统一管理项目切换、节点/连线编辑、多步撤销重做、原生网格排列、视口裁剪统计与后台消息同步。
 */

import {
  createNativeArrangePlugin,
  createNativeCompareNodePlugin,
  createNativeRuntimeBridgePlugin,
  createNativeViewportCullingPlugin
} from "../plugins/nativePlugins.js";

const MAX_UNDO_STACK = 30;

export function createCanvasStore({
  repository,
  runtimeBridge = createNativeRuntimeBridgePlugin(),
  arrangePlugin = createNativeArrangePlugin(),
  comparePlugin = createNativeCompareNodePlugin(),
  cullingPlugin = createNativeViewportCullingPlugin()
} = {}) {
  if (!repository) throw new TypeError("createCanvasStore 需要 CoreCanvasRepository 实例。");

  const listeners = new Set();
  const state = {
    projects: [],
    activeProjectId: null,
    activeProject: null,
    selectedNodeIds: [],
    snapEnabled: true,
    viewport: { x: 0, y: 0, zoom: 1, width: 1600, height: 900 },
    culling: { total: 0, visibleCount: 0, offscreenCount: 0, loadLevel: "normal" },
    undoStack: [],
    redoStack: [],
    statusText: "",
    busy: false
  };

  function emit() {
    const snap = getState();
    for (const listener of listeners) {
      try { listener(snap); } catch { /* ignore subscriber error */ }
    }
  }

  function recomputeCulling() {
    const nodes = state.activeProject?.graph?.nodes || [];
    state.culling = cullingPlugin.evaluateViewport(nodes, state.viewport, state.selectedNodeIds);
  }

  function getState() {
    return {
      projects: state.projects,
      activeProjectId: state.activeProjectId,
      activeProject: state.activeProject,
      selectedNodeIds: [...state.selectedNodeIds],
      snapEnabled: state.snapEnabled,
      viewport: { ...state.viewport },
      culling: { ...state.culling },
      canUndo: state.undoStack.length > 0,
      canRedo: state.redoStack.length > 0,
      statusText: state.statusText,
      busy: state.busy,
      writeGate: repository.getWriteGateStatus()
    };
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function pushUndo(graph) {
    state.undoStack.push(structuredClone(graph));
    if (state.undoStack.length > MAX_UNDO_STACK) state.undoStack.shift();
    state.redoStack = [];
  }

  async function init() {
    state.busy = true;
    emit();
    try {
      let projects = await repository.listProjects();
      if (!projects.length) {
        const starter = await repository.createProject("默认画布");
        projects = [starter];
      }
      state.projects = projects;
      state.activeProjectId = projects[0].id;
      state.activeProject = projects[0];
      state.selectedNodeIds = [];
      state.undoStack = [];
      state.redoStack = [];
      recomputeCulling();
      return getState();
    } finally {
      state.busy = false;
      emit();
    }
  }

  async function selectProject(projectId) {
    const loaded = await repository.loadProject(projectId);
    if (!loaded) return null;
    state.activeProjectId = loaded.id;
    state.activeProject = loaded;
    state.selectedNodeIds = [];
    state.undoStack = [];
    state.redoStack = [];
    recomputeCulling();
    emit();
    return loaded;
  }

  async function createProject(name) {
    const created = await repository.createProject(name);
    state.projects = await repository.listProjects();
    state.activeProjectId = created.id;
    state.activeProject = created;
    state.selectedNodeIds = [];
    state.undoStack = [];
    state.redoStack = [];
    recomputeCulling();
    emit();
    return created;
  }

  async function commitGraphMutation(mutateFn, { recordUndo = true } = {}) {
    if (!state.activeProjectId || !state.activeProject) return null;
    if (recordUndo) pushUndo(state.activeProject.graph);
    const updated = await repository.mutateProject(state.activeProjectId, (project) => ({
      ...project,
      graph: mutateFn(project.graph)
    }));
    state.activeProject = updated;
    state.projects = state.projects.map((p) => (p.id === updated.id ? updated : p));
    recomputeCulling();
    emit();
    return updated;
  }

  async function addNode(node) {
    const id = node.id || `${node.kind || "node"}-${globalThis.crypto.randomUUID()}`;
    const pos = arrangePlugin.snapPosition(node.position || { x: 120, y: 120 }, { enabled: state.snapEnabled });
    const created = { ...node, id, position: pos };
    await commitGraphMutation((graph) => ({
      ...graph,
      nodes: [...graph.nodes, created]
    }));
    return created;
  }

  async function updateNodePositions(positionUpdates, { recordUndo = true } = {}) {
    if (!positionUpdates || Object.keys(positionUpdates).length === 0) return null;
    return commitGraphMutation((graph) => ({
      ...graph,
      nodes: graph.nodes.map((node) => {
        const nextPos = positionUpdates[node.id];
        if (!nextPos) return node;
        return {
          ...node,
          position: arrangePlugin.snapPosition(nextPos, { enabled: state.snapEnabled })
        };
      })
    }), { recordUndo });
  }

  async function connectEdge({ source, target, kind = "input" }) {
    if (!source || !target || source === target) return null;
    const edgeId = `edge-${globalThis.crypto.randomUUID()}`;
    await commitGraphMutation((graph) => {
      if (graph.edges.some((e) => e.source === source && e.target === target)) return graph;
      const nextNodes = graph.nodes.map((n) => (
        n.id === target && n.kind === "task"
          ? { ...n, inputEdgeOrder: [...(n.inputEdgeOrder || []), edgeId] }
          : n
      ));
      return {
        ...graph,
        nodes: nextNodes,
        edges: [...graph.edges, { id: edgeId, source, target, kind }]
      };
    });
    return edgeId;
  }

  async function arrangeSelection(options = {}) {
    const nodes = state.activeProject?.graph?.nodes || [];
    const layoutMap = arrangePlugin.computeGridLayout(nodes, state.selectedNodeIds, options);
    if (layoutMap.size === 0) return false;
    const updates = Object.fromEntries(layoutMap.entries());
    await updateNodePositions(updates, { recordUndo: true });
    return true;
  }

  async function undo() {
    if (!state.undoStack.length || !state.activeProject) return false;
    state.redoStack.push(structuredClone(state.activeProject.graph));
    const previous = state.undoStack.pop();
    await commitGraphMutation(() => previous, { recordUndo: false });
    return true;
  }

  async function redo() {
    if (!state.redoStack.length || !state.activeProject) return false;
    state.undoStack.push(structuredClone(state.activeProject.graph));
    const next = state.redoStack.pop();
    await commitGraphMutation(() => next, { recordUndo: false });
    return true;
  }

  function setSelection(ids) {
    state.selectedNodeIds = [...new Set(Array.isArray(ids) ? ids : [])];
    recomputeCulling();
    emit();
  }

  function setSnapEnabled(enabled) {
    state.snapEnabled = Boolean(enabled);
    emit();
  }

  function setViewport(viewport) {
    state.viewport = { ...state.viewport, ...viewport };
    recomputeCulling();
    emit();
  }

  async function applyRuntimeEvent(message) {
    if (!message || !state.activeProjectId || message.projectId !== state.activeProjectId) return false;
    if (message.persisted === true || message.type === "TASK_RESULT") {
      const reloaded = await repository.loadProject(state.activeProjectId);
      if (reloaded) {
        state.activeProject = reloaded;
        recomputeCulling();
        emit();
        return true;
      }
    }
    return false;
  }

  return Object.freeze({
    plugins: Object.freeze({
      arrange: arrangePlugin,
      compare: comparePlugin,
      culling: cullingPlugin,
      runtimeBridge
    }),
    repository,
    subscribe,
    getState,
    init,
    selectProject,
    createProject,
    addNode,
    updateNodePositions,
    connectEdge,
    arrangeSelection,
    undo,
    redo,
    setSelection,
    setSnapEnabled,
    setViewport,
    applyRuntimeEvent
  });
}
