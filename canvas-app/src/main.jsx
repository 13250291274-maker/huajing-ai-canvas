/**
 * 画境 AI 画布 4.0 新内核浏览器入口（打包输出至 renderer/canvas/assets/canvas-next.js）。
 */

import React from "react";
import { createRoot } from "react-dom/client";
import { createCoreCanvasRepository } from "./storage/coreRepository.js";
import { createNativeRuntimeBridgePlugin } from "./plugins/nativePlugins.js";
import { createCanvasStore } from "./store/canvasStore.js";
import { CanvasNextApp } from "./App.jsx";

export function mountCanvasNext(container = document.getElementById("root")) {
  if (!container) throw new Error("找不到画布挂载容器 #root。");

  const repository = createCoreCanvasRepository();
  const runtimeBridge = createNativeRuntimeBridgePlugin({
    sendMessage: (msg) => globalThis.chrome?.runtime?.sendMessage?.(msg),
    subscribe: (handler) => {
      const api = globalThis.chrome?.runtime?.onMessage;
      if (!api?.addListener) return () => {};
      const listener = (message) => { void handler(message); };
      api.addListener(listener);
      return () => api.removeListener?.(listener);
    }
  });

  const store = createCanvasStore({ repository, runtimeBridge });
  runtimeBridge.attach((event) => store.applyRuntimeEvent(event));

  // 注册新内核句柄，供工作台 bootstrap 与便携备份写锁直接协同（无需原型猴子补丁，零新增 __jsb* 全局变量）
  globalThis.huajingCanvasNext = Object.freeze({
    engine: "next",
    store,
    repository,
    pauseWrites: (reason) => repository.pauseWrites(reason),
    resumeWrites: () => repository.resumeWrites(),
    withWritePermit: (work) => repository.withWritePermit(work),
    getWriteGateStatus: () => repository.getWriteGateStatus()
  });

  // 向现有工作台桥接契约注册只读/受控入口，使画廊、批量与配方模块无缝衔接新内核
  const bridgePolicy = globalThis.__jsbCanvasWorkbenchBridgePolicy;
  if (bridgePolicy?.createWorkbenchBridge && bridgePolicy?.createWriteTracker) {
    const writeTracker = bridgePolicy.createWriteTracker();
    globalThis.__jsbCanvasWorkbenchBridge = bridgePolicy.createWorkbenchBridge({
      getState: () => ({ project: store.getState().activeProject }),
      readProject: (projectId) => repository.loadProject(projectId),
      listProjects: async () => (await repository.listProjects()).map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
      createProject: (name) => store.createProject(name),
      openProject: async (projectId) => Boolean(await store.selectProject(projectId)),
      refreshCurrentProject: async () => {
        const activeId = store.getState().activeProjectId;
        return activeId ? Boolean(await store.selectProject(activeId)) : false;
      },
      canRefreshCurrentProject: () => {
        const nodes = store.getState().activeProject?.graph?.nodes || [];
        return !nodes.some((n) => n?.kind === "task" && ["queued", "submitting", "running"].includes(n.status));
      },
      writeTracker
    });
  }

  const root = createRoot(container);
  root.render(React.createElement(CanvasNextApp, { store }));
  return { root, store, repository };
}

if (typeof document !== "undefined" && document.getElementById("root")) {
  mountCanvasNext(document.getElementById("root"));
}
