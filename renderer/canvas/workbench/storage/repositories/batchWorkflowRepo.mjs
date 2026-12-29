
export function createBatchWorkflowRepository({
  databasePromise,
  runTransaction,
  itemKey,
  assertStoredId,
  assertTemplateRecord,
  assertRunRecord,
  namedStoreError
}) {
  function prepareBatch({ batch, items, command }) {
    return runTransaction(databasePromise, ["batches", "batchItems", "commandJournal"], "readwrite", (transaction) => {
      transaction.objectStore("batches").add(batch);

      const itemStore = transaction.objectStore("batchItems");
      for (const item of items) {
        itemStore.add({
          ...item,
          key: item.key ?? itemKey(batch.batchId, item.itemId),
          batchId: batch.batchId,
          projectId: batch.projectId
        });
      }

      transaction.objectStore("commandJournal").add({ ...command, batchId: batch.batchId });
    });
  }

  function getCommand(commandId) {
    return runTransaction(databasePromise, "commandJournal", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("commandJournal").get(commandId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getBatch(batchId) {
    return runTransaction(databasePromise, "batches", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("batches").get(batchId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listBatches(limit = 100) {
    return runTransaction(databasePromise, "batches", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("batches").getAll();
      request.onsuccess = () => {
        result = request.result.sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt)).slice(0, limit);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listBatchItems(batchId) {
    return runTransaction(databasePromise, "batchItems", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("batchItems").index("byBatchId").getAll(batchId);
      request.onsuccess = () => {
        result = request.result.sort((left, right) => Number(left.ordinal) - Number(right.ordinal));
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function patchCommand(commandId, patch) {
    return runTransaction(databasePromise, "commandJournal", "readwrite", (transaction) => {
      let result;
      const store = transaction.objectStore("commandJournal");
      const request = store.get(commandId);
      request.onsuccess = () => {
        if (!request.result) return;
        result = { ...request.result, ...patch, commandId, batchId: request.result.batchId };
        store.put(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function patchBatch(batchId, patch) {
    return runTransaction(databasePromise, "batches", "readwrite", (transaction) => {
      let result;
      const store = transaction.objectStore("batches");
      const request = store.get(batchId);
      request.onsuccess = () => {
        if (!request.result) return;
        result = { ...request.result, ...patch, batchId };
        store.put(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function patchBatchItem(batchId, itemId, patch) {
    return runTransaction(databasePromise, "batchItems", "readwrite", (transaction) => {
      let result;
      const store = transaction.objectStore("batchItems");
      const request = store.index("byBatchId").getAll(batchId);
      request.onsuccess = () => {
        const item = request.result.find((entry) => entry.itemId === itemId);
        if (!item) return;
        result = { ...item, ...patch, key: item.key, batchId, itemId: item.itemId };
        store.put(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function createTemplate(template) {
    const snapshot = assertTemplateRecord(template);
    if (snapshot.revision !== 1) throw new RangeError("新建模板必须从修订版 1 开始。");
    return runTransaction(databasePromise, ["workflowTemplates", "workflowTemplateRevisions"], "readwrite", (transaction) => {
      transaction.objectStore("workflowTemplates").add({
        templateId: snapshot.templateId,
        currentRevision: 1,
        createdAt: Date.now(),
        updatedAt: Date.now()
      });
      transaction.objectStore("workflowTemplateRevisions").add(structuredClone(snapshot));
      return structuredClone(snapshot);
    });
  }

  function appendTemplateRevision(template, expectedCurrentRevision) {
    const snapshot = assertTemplateRecord(template);
    if (!Number.isSafeInteger(expectedCurrentRevision) || expectedCurrentRevision < 1
      || snapshot.revision !== expectedCurrentRevision + 1) throw new TypeError("模板修订 CAS 参数无效。");
    return runTransaction(databasePromise, ["workflowTemplates", "workflowTemplateRevisions"], "readwrite", (transaction, abort) => {
      let result;
      const templates = transaction.objectStore("workflowTemplates");
      const currentRequest = templates.get(snapshot.templateId);
      currentRequest.onsuccess = () => {
        const current = currentRequest.result;
        if (!current) {
          abort(namedStoreError("NotFoundError", "找不到工作流模板。"));
          return;
        }
        if (current.currentRevision !== expectedCurrentRevision) {
          abort(namedStoreError("ConflictError", "工作流模板已被其他操作修订。"));
          return;
        }
        const stored = structuredClone(snapshot);
        transaction.objectStore("workflowTemplateRevisions").add(stored);
        templates.put({ ...current, currentRevision: snapshot.revision, updatedAt: Date.now() });
        result = stored;
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getTemplateRevision(templateId, revision) {
    assertStoredId(templateId, "工作流模板");
    if (!Number.isSafeInteger(revision) || revision < 1) throw new TypeError("模板修订号无效。");
    return runTransaction(databasePromise, "workflowTemplateRevisions", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("workflowTemplateRevisions").get([templateId, revision]);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getCurrentTemplate(templateId) {
    assertStoredId(templateId, "工作流模板");
    return runTransaction(databasePromise, ["workflowTemplates", "workflowTemplateRevisions"], "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("workflowTemplates").get(templateId);
      request.onsuccess = () => {
        if (!request.result) return;
        const revisionRequest = transaction.objectStore("workflowTemplateRevisions").get([templateId, request.result.currentRevision]);
        revisionRequest.onsuccess = () => { result = revisionRequest.result; };
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listCurrentTemplates() {
    return runTransaction(databasePromise, ["workflowTemplates", "workflowTemplateRevisions"], "readonly", (transaction, abort) => {
      let result = [];
      const templatesRequest = transaction.objectStore("workflowTemplates").getAll();
      templatesRequest.onsuccess = () => {
        const templates = templatesRequest.result;
        if (templates.length === 0) return;
        let remaining = templates.length;
        const current = [];
        for (const entry of templates) {
          const revisionRequest = transaction.objectStore("workflowTemplateRevisions").get([entry.templateId, entry.currentRevision]);
          revisionRequest.onsuccess = () => {
            if (!revisionRequest.result) {
              abort(namedStoreError("NotFoundError", "工作流模板当前修订缺失。"));
              return;
            }
            current.push(revisionRequest.result);
            if (--remaining === 0) {
              result = current.sort((left, right) => left.templateId < right.templateId ? -1 : left.templateId > right.templateId ? 1 : 0);
            }
          };
        }
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listTemplateRevisions(templateId) {
    assertStoredId(templateId, "工作流模板");
    return runTransaction(databasePromise, "workflowTemplateRevisions", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("workflowTemplateRevisions").index("byTemplateId").getAll(templateId);
      request.onsuccess = () => { result = request.result.sort((left, right) => right.revision - left.revision); };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function createRun(run) {
    assertRunRecord(run);
    const storedRun = structuredClone(run);
    return runTransaction(databasePromise, "workflowRuns", "readwrite", (transaction) => {
      transaction.objectStore("workflowRuns").add({ workflowId: run.workflowId, revision: 1, run: storedRun });
      return storedRun;
    });
  }

  function getRunSnapshot(workflowId) {
    assertStoredId(workflowId, "工作流运行记录");
    return runTransaction(databasePromise, "workflowRuns", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("workflowRuns").get(workflowId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  async function getRun(workflowId) {
    return (await getRunSnapshot(workflowId))?.run;
  }

  function listRuns() {
    return runTransaction(databasePromise, "workflowRuns", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("workflowRuns").getAll();
      request.onsuccess = () => { result = request.result.map(({ run }) => run); };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function updateRun(workflowId, updater) {
    assertStoredId(workflowId, "工作流运行记录");
    if (typeof updater !== "function") throw new TypeError("工作流更新需要同步回调。");
    return runTransaction(databasePromise, "workflowRuns", "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore("workflowRuns");
      const request = store.get(workflowId);
      request.onsuccess = () => {
        const stored = request.result;
        if (!stored) return;
        try {
          const next = updater(structuredClone(stored.run));
          if (next && typeof next.then === "function") throw new TypeError("工作流持久更新回调必须同步完成。");
          if (next === undefined) {
            result = structuredClone(stored.run);
            return;
          }
          assertRunRecord(next);
          if (next.workflowId !== workflowId) throw new TypeError("工作流更新不能更改运行编号。");
          const nextRun = structuredClone(next);
          store.put({ workflowId, revision: stored.revision + 1, run: nextRun });
          result = nextRun;
        } catch (error) {
          abort(error);
        }
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function replaceRun(workflowId, expectedRevision, run) {
    assertStoredId(workflowId, "工作流运行记录");
    assertRunRecord(run);
    if (run.workflowId !== workflowId || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new TypeError("工作流更新 CAS 参数无效。");
    }
    return runTransaction(databasePromise, "workflowRuns", "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore("workflowRuns");
      const request = store.get(workflowId);
      request.onsuccess = () => {
        if (!request.result) {
          abort(namedStoreError("NotFoundError", "找不到工作流运行记录。"));
          return;
        }
        if (request.result.revision !== expectedRevision) {
          abort(namedStoreError("ConflictError", "工作流运行记录已被其他操作更新。"));
          return;
        }
        result = structuredClone(run);
        store.put({ workflowId, revision: expectedRevision + 1, run: result });
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }


  return {
    prepareBatch,
    getCommand,
    getBatch,
    listBatches,
    listBatchItems,
    patchCommand,
    patchBatch,
    patchBatchItem,
    createTemplate,
    appendTemplateRevision,
    getTemplateRevision,
    getCurrentTemplate,
    listCurrentTemplates,
    listTemplateRevisions,
    createRun,
    getRunSnapshot,
    getRun,
    listRuns,
    updateRun,
    replaceRun
  };
}
