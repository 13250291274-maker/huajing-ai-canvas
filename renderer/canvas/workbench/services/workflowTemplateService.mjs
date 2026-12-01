import { createWorkflowTemplate, reviseWorkflowTemplate } from "../domain/workflowTemplate.mjs";

function assertStore(store) {
  const methods = [
    "createTemplate",
    "appendTemplateRevision",
    "getCurrentTemplate",
    "getTemplateRevision",
    "listTemplateRevisions"
  ];
  if (!store || methods.some((method) => typeof store[method] !== "function")) {
    throw new TypeError("工作流模板需要持久目录服务。");
  }
}

function assertTemplateId(templateId) {
  if (typeof templateId !== "string" || !templateId.trim()) throw new RangeError("工作流模板编号无效。");
}

function normalizeStoredTemplate(template, templateId, revision) {
  if (!template) return null;
  const snapshot = createWorkflowTemplate(template);
  if (snapshot.templateId !== templateId || (revision !== undefined && snapshot.revision !== revision)) {
    throw new TypeError("持久模板修订与请求不匹配。");
  }
  return snapshot;
}

export function createWorkflowTemplateService({ store } = {}) {
  assertStore(store);

  async function create(template) {
    const snapshot = createWorkflowTemplate(template);
    if (snapshot.revision !== 1) throw new RangeError("新建模板必须从修订版 1 开始。");
    const stored = await store.createTemplate(snapshot);
    return normalizeStoredTemplate(stored || snapshot, snapshot.templateId, 1);
  }

  async function get(templateId) {
    assertTemplateId(templateId);
    return normalizeStoredTemplate(await store.getCurrentTemplate(templateId), templateId);
  }

  async function getRevision(templateId, revision) {
    assertTemplateId(templateId);
    if (!Number.isSafeInteger(revision) || revision < 1) throw new RangeError("模板修订号无效。");
    return normalizeStoredTemplate(await store.getTemplateRevision(templateId, revision), templateId, revision);
  }

  async function listRevisions(templateId) {
    assertTemplateId(templateId);
    const revisions = await store.listTemplateRevisions(templateId);
    if (!Array.isArray(revisions)) throw new TypeError("模板历史记录格式无效。");
    return revisions
      .map((template) => normalizeStoredTemplate(template, templateId))
      .sort((left, right) => right.revision - left.revision);
  }

  async function revise(templateId, patch) {
    const current = await get(templateId);
    if (!current) throw new RangeError("找不到要修订的工作流模板。");
    const next = reviseWorkflowTemplate(current, patch);
    const stored = await store.appendTemplateRevision(next, current.revision);
    return normalizeStoredTemplate(stored || next, templateId, next.revision);
  }

  return Object.freeze({ create, get, getRevision, listRevisions, revise });
}
