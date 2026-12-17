(function (global) {
  "use strict";

  const CAPABILITIES = Object.freeze({
    queryProject: true,
    listProjects: true,
    createProject: true,
    openProject: true,
    requestRefresh: true,
    writeCurrentProject: false
  });

  function createWriteTracker() {
    let pendingCount = 0;
    let revision = 0;

    function signal(writing) {
      if (typeof global.CustomEvent === "function" && typeof global.dispatchEvent === "function") {
        global.dispatchEvent(new global.CustomEvent("huajing-project-write", { detail: writing }));
      }
    }

    function begin() {
      pendingCount += 1;
      if (pendingCount === 1) signal(true);
      revision += 1;
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        pendingCount -= 1;
        if (pendingCount === 0) signal(false);
      };
    }

    return Object.freeze({
      begin,
      run(work) {
        const finish = begin();
        return Promise.resolve().then(work).finally(finish);
      },
      hasPendingWrites: () => pendingCount > 0,
      getPendingCount: () => pendingCount,
      getRevision: () => revision
    });
  }

  async function runGuardedProjectLoad({ writeTracker, load, shouldApply, apply, discard }) {
    if (writeTracker.hasPendingWrites()) return false;
    const startingRevision = writeTracker.getRevision();
    const value = await load();
    if (value == null) return false;

    if (
      writeTracker.hasPendingWrites() ||
      writeTracker.getRevision() !== startingRevision ||
      !shouldApply()
    ) {
      await discard?.(value);
      return false;
    }

    await apply(value);
    return true;
  }

  function createWorkbenchBridge({
    getState,
    readProject,
    listProjects,
    createProject,
    openProject,
    refreshCurrentProject,
    canRefreshCurrentProject,
    writeTracker
  } = {}) {
    if (
      typeof getState !== "function" ||
      typeof readProject !== "function" ||
      typeof listProjects !== "function" ||
      typeof createProject !== "function" ||
      typeof openProject !== "function" ||
      typeof refreshCurrentProject !== "function" ||
      typeof canRefreshCurrentProject !== "function" ||
      !writeTracker
    ) {
      throw new TypeError("Workbench bridge dependencies are incomplete.");
    }

    return Object.freeze({
      capabilities: () => CAPABILITIES,
      async listProjects() {
        return listProjects();
      },
      async queryProject(projectId) {
        if (projectId === undefined) {
          const project = getState()?.project;
          return project == null ? null : structuredClone(project);
        }
        if (typeof projectId !== "string" || !projectId.trim()) {
          throw new TypeError("A project ID is required.");
        }
        const project = await readProject(projectId);
        return project == null ? null : structuredClone(project);
      },
      async createProject(name) {
        if (typeof name !== "string" || !name.trim()) {
          throw new TypeError("A project name is required.");
        }
        const previousId = getState()?.project?.id;
        await createProject(name.trim());
        const project = getState()?.project;
        if (!project || project.id === previousId) {
          throw new Error("The React project store did not create a new project.");
        }
        return structuredClone(project);
      },
      async openProject(projectId) {
        if (typeof projectId !== "string" || !projectId.trim()) {
          throw new TypeError("A project ID is required.");
        }
        const opened = await openProject(projectId);
        const project = getState()?.project;
        if (opened === false || project?.id !== projectId) {
          throw new Error("The React project store did not open the requested project.");
        }
        return structuredClone(project);
      },
      async requestRefresh(projectId) {
        const currentProjectId = getState()?.project?.id;
        if (!currentProjectId) throw new Error("There is no current project to refresh.");
        if (projectId !== undefined && projectId !== currentProjectId) {
          throw new Error("Refresh is limited to the current project.");
        }
        if (!canRefreshCurrentProject()) {
          throw new Error("Refresh is unavailable while a project task is active.");
        }
        if (writeTracker.hasPendingWrites()) {
          throw new Error("A pending project write prevents refresh.");
        }
        const startingRevision = writeTracker.getRevision();
        const refreshed = await refreshCurrentProject();
        if (
          refreshed === false ||
          writeTracker.hasPendingWrites() ||
          writeTracker.getRevision() !== startingRevision ||
          getState()?.project?.id !== currentProjectId
        ) {
          throw new Error("The current project changed while refresh was loading.");
        }
        return { refreshed: true, projectId: currentProjectId };
      }
    });
  }

  global.__jsbCanvasWorkbenchBridgePolicy = {
    createWriteTracker,
    runGuardedProjectLoad,
    createWorkbenchBridge
  };
  if (typeof module === "object" && module.exports) {
    module.exports = global.__jsbCanvasWorkbenchBridgePolicy;
  }
})(globalThis);
