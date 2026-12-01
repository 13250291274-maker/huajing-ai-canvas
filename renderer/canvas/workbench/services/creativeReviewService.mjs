import { listCreativeProjectVersionIndex } from "../domain/creativeVersionIndex.mjs";

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}不能为空。`);
  return value;
}

function copyTextList(value, label) {
  if (!Array.isArray(value)) throw new TypeError(`${label}必须是数组。`);
  const copy = [];
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) throw new TypeError(`${label}不能包含空项。`);
    copy.push(requiredText(value[index], label));
  }
  return copy;
}

const BOARD_STATUSES = new Set(["pending", "selected", "rejected"]);

function requiredScore(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 5) {
    throw new RangeError("评分必须在0到5之间。");
  }
  return value;
}

export function createCreativeReviewService({ projects, versionService, reviewDecisions, uuid, now } = {}) {
  if (typeof reviewDecisions?.appendDecision !== "function"
    || typeof reviewDecisions?.listDecisionsByProject !== "function"
    || typeof uuid !== "function" || typeof now !== "function") {
    throw new TypeError("创作评审存储或编号服务无效。");
  }
  let boardWriteQueue = Promise.resolve();

  async function appendDecision(input = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("评审数据无效。");
    const projectId = requiredText(input.projectId, "项目编号");
    const versionId = requiredText(input.versionId, "版本编号");
    const decision = requiredText(input.decision, "评审决策");
    const candidateVersionIds = copyTextList(input.candidateVersionIds, "对比候选版本");
    if (candidateVersionIds.length < 2 || candidateVersionIds.length > 4) {
      throw new RangeError("对比候选必须为2到4个版本。");
    }
    if (new Set(candidateVersionIds).size !== candidateVersionIds.length) throw new TypeError("对比候选不能重复。");
    if (!candidateVersionIds.includes(versionId)) throw new TypeError("评审版本必须在对比候选中。");

    const versionIndex = await listCreativeProjectVersionIndex({ projects, versionService, projectId });
    for (const id of candidateVersionIds) {
      if (!versionIndex.has(id)) throw new Error("对比版本不属于该项目。");
    }

    const score = requiredScore(input.score);
    const tags = input.tags === undefined ? [] : copyTextList(input.tags, "评审标签");
    const note = input.note === undefined ? "" : input.note;
    if (typeof note !== "string") throw new TypeError("评审备注必须是文本。");

    const id = requiredText(uuid(), "评审编号");
    const createdAt = now();
    if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) throw new TypeError("评审时间无效。");
    return reviewDecisions.appendDecision({
      id: `review-${id}`,
      projectId,
      versionId,
      candidateVersionIds,
      decision,
      score,
      tags,
      note,
      createdAt
    });
  }

  async function appendBoardRecordInOrder(input = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("候选板记录无效。");
    const projectId = requiredText(input.projectId, "项目编号");
    const versionId = requiredText(input.versionId, "版本编号");
    const status = input.status === undefined ? "pending" : input.status;
    if (!BOARD_STATUSES.has(status)) throw new TypeError("候选状态无效。");
    const score = requiredScore(input.score);
    const tags = input.tags === undefined ? [] : copyTextList(input.tags, "评审标签");
    const note = input.notes === undefined ? (input.note === undefined ? "" : input.note) : input.notes;
    if (typeof note !== "string") throw new TypeError("评审备注必须是文本。");

    const versionIndex = await listCreativeProjectVersionIndex({ projects, versionService, projectId });
    if (!versionIndex.has(versionId)) throw new Error("候选版本不属于该项目。");

    const records = await reviewDecisions.listDecisionsByProject(projectId);
    if (!Array.isArray(records)) throw new TypeError("评审记录列表无效。");
    const latestBoardTime = records.reduce((latest, record) => record?.type === "candidate-board"
      && typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
      ? Math.max(latest, record.createdAt) : latest, -Infinity);
    let createdAt = now();
    if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) throw new TypeError("评审时间无效。");
    if (Number.isFinite(latestBoardTime)) createdAt = Math.max(createdAt, latestBoardTime + 1);

    const id = requiredText(uuid(), "评审编号");
    return reviewDecisions.appendDecision({
      id: `review-board-${id}`,
      type: "candidate-board",
      projectId,
      versionId,
      status,
      score,
      tags,
      note,
      createdAt
    });
  }

  function appendBoardRecord(input = {}) {
    const capturedInput = input && typeof input === "object" && !Array.isArray(input)
      ? { ...input, ...(Array.isArray(input.tags) ? { tags: [...input.tags] } : {}) }
      : input;
    const operation = boardWriteQueue.then(() => appendBoardRecordInOrder(capturedInput));
    boardWriteQueue = operation.catch(() => {});
    return operation;
  }

  async function listBoard({ projectId, status } = {}) {
    const normalizedProjectId = requiredText(projectId, "项目编号");
    if (status !== undefined && !BOARD_STATUSES.has(status)) throw new TypeError("候选状态无效。");
    const project = await projects.getProject(normalizedProjectId);
    if (!project || project.id !== normalizedProjectId) throw new Error("项目不存在。");
    const records = await reviewDecisions.listDecisionsByProject(normalizedProjectId);
    if (!Array.isArray(records)) throw new TypeError("评审记录列表无效。");

    const latestByVersion = new Map();
    const boardRecords = records.filter((record) => record?.type === "candidate-board")
      .sort((left, right) => Number(right.createdAt) - Number(left.createdAt)
        || String(right.id).localeCompare(String(left.id), "en"));
    for (const record of boardRecords) {
      if (typeof record.versionId === "string" && !latestByVersion.has(record.versionId)) {
        latestByVersion.set(record.versionId, record);
      }
    }
    return [...latestByVersion.values()].filter((record) => status === undefined || record.status === status);
  }

  return Object.freeze({ appendDecision, appendBoardRecord, listBoard });
}
