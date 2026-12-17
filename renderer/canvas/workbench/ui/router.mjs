export const WORKBENCH_VIEWS = Object.freeze([
  Object.freeze({ id: "canvas", label: "画布" }),
  Object.freeze({ id: "assistant", label: "AI 创作助手" }),
  Object.freeze({ id: "gallery", label: "结果画廊" }),
  Object.freeze({ id: "tasks", label: "任务" }),
  Object.freeze({ id: "batches", label: "批次" }),
  Object.freeze({ id: "workflows", label: "工作流" }),
  Object.freeze({ id: "creative", label: "创作工作室" }),
  Object.freeze({ id: "assets", label: "素材" }),
  Object.freeze({ id: "exports", label: "导出" }),
  Object.freeze({ id: "backup", label: "备份与恢复" }),
  Object.freeze({ id: "refinement", label: "逐块 AI 精修" })
]);

const viewIds = new Set(WORKBENCH_VIEWS.map(({ id }) => id));

export function createWorkbenchRouter(initialState = {}) {
  const state = {
    view: viewIds.has(initialState.view) ? initialState.view : "canvas",
    projectId: initialState.projectId ?? null,
    filters: { ...(initialState.filters || {}) },
    selectedId: initialState.selectedId ?? null,
    taskSelectedKey: initialState.taskSelectedKey ?? null
  };

  function getState() {
    return {
      view: state.view,
      projectId: state.projectId,
      filters: { ...state.filters },
      selectedId: state.selectedId,
      taskSelectedKey: state.taskSelectedKey
    };
  }

  return Object.freeze({
    getState,
    navigate(view) {
      if (!viewIds.has(view)) throw new RangeError("Unknown workbench view.");
      state.view = view;
      return getState();
    },
    setProject(projectId) {
      state.projectId = projectId ?? null;
      return getState();
    },
    setFilter(name, value) {
      state.filters[name] = value;
      return getState();
    },
    select(selectedId) {
      state.selectedId = selectedId ?? null;
      return getState();
    },
    selectTask(taskKey) {
      state.taskSelectedKey = taskKey ?? null;
      return getState();
    }
  });
}
