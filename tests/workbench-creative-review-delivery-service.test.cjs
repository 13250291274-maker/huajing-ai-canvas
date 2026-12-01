const assert = require("node:assert/strict");
const test = require("node:test");

let createCreativeVersionService;
let createCreativeReviewService;
let createCreativeDeliverySetService;
test.before(async () => {
  ({ createCreativeVersionService } = await import("../renderer/canvas/workbench/services/creativeVersionService.mjs"));
  ({ createCreativeReviewService } = await import("../renderer/canvas/workbench/services/creativeReviewService.mjs"));
  ({ createCreativeDeliverySetService } = await import("../renderer/canvas/workbench/services/creativeDeliverySetService.mjs"));
});

function makeFixture() {
  const projects = new Map([
    ["project-one", { id: "project-one", archived: false }],
    ["project-two", { id: "project-two", archived: false }]
  ]);
  const assets = new Map([
    ["asset-one", { id: "asset-one", projectId: "project-one", sha256: "a".repeat(64), size: 12, mimeType: "image/png" }],
    ["asset-two", { id: "asset-two", projectId: "project-two", sha256: "b".repeat(64), size: 13, mimeType: "image/jpeg" }]
  ]);
  const versionRecords = new Map();
  const reviewRecords = new Map();
  const deliveryRecords = new Map();
  let id = 0;
  let timestamp = 100;
  const projectStore = { getProject: async (key) => projects.get(key) || null };
  const assetStore = { getAsset: async (key) => assets.get(key) || null };
  const versionStore = {
    createVersion: async (record) => {
      versionRecords.set(record.id, structuredClone(record));
      return structuredClone(record);
    },
    getVersion: async (key) => versionRecords.get(key) || null,
    listVersionsByProject: async (projectId) => [...versionRecords.values()]
      .filter((record) => record.projectId === projectId)
      .map((record) => structuredClone(record))
  };
  const versionService = createCreativeVersionService({
    projects: projectStore,
    assets: assetStore,
    versions: versionStore,
    uuid: () => `version-${++id}`,
    now: () => ++timestamp
  });
  const reviewDecisions = {
    appendDecision: async (record) => {
      if (reviewRecords.has(record.id)) throw new Error("duplicate review");
      reviewRecords.set(record.id, structuredClone(record));
      return structuredClone(record);
    },
    listDecisionsByProject: async (projectId) => [...reviewRecords.values()]
      .filter((record) => record.projectId === projectId)
      .map((record) => structuredClone(record))
  };
  const deliverySets = {
    createDeliverySet: async (record) => {
      if (deliveryRecords.has(record.id)) throw new Error("duplicate delivery set");
      const saved = { ...structuredClone(record), revision: 1 };
      deliveryRecords.set(record.id, saved);
      return structuredClone(saved);
    },
    getDeliverySet: async (key) => deliveryRecords.get(key) ? structuredClone(deliveryRecords.get(key)) : null,
    updateDeliverySet: async (key, expectedRevision, patch) => {
      const current = deliveryRecords.get(key);
      if (!current) throw new Error("missing delivery set");
      if (current.revision !== expectedRevision) throw new Error("stale revision");
      if (current.frozen && (Object.hasOwn(patch, "snapshot") || Object.hasOwn(patch, "frozen"))) {
        throw new Error("交付快照已冻结");
      }
      const saved = { ...current, ...structuredClone(patch), revision: expectedRevision + 1 };
      deliveryRecords.set(key, saved);
      return structuredClone(saved);
    }
  };
  return {
    projects: projectStore,
    versionService,
    reviewDecisions,
    deliverySets,
    versionRecords,
    reviewRecords,
    deliveryRecords,
    nextId: () => `record-${++id}`,
    now: () => ++timestamp,
    addVersion(projectId = "project-one", assetId = "asset-one", prompt = "prompt") {
      return versionService.createVersion({ projectId, assetId, recipeSnapshot: { prompt } });
    }
  };
}

test("appends review scores, tags, notes, and two to four owned comparison candidates", async () => {
  const fixture = makeFixture();
  const candidates = [];
  for (let index = 0; index < 5; index += 1) candidates.push(await fixture.addVersion("project-one", "asset-one", `prompt-${index}`));
  const foreignVersion = await fixture.addVersion("project-two", "asset-two", "foreign");
  const service = createCreativeReviewService({
    projects: fixture.projects,
    versionService: fixture.versionService,
    reviewDecisions: fixture.reviewDecisions,
    uuid: fixture.nextId,
    now: fixture.now
  });
  const tags = ["hero", "clean"];
  const decision = await service.appendDecision({
    projectId: "project-one",
    versionId: candidates[1].id,
    candidateVersionIds: candidates.slice(0, 4).map(({ id }) => id),
    decision: "approved",
    score: 4.5,
    tags,
    note: "  保留原文  "
  });
  tags.push("changed");

  assert.equal(decision.projectId, "project-one");
  assert.equal(decision.versionId, candidates[1].id);
  assert.deepEqual(decision.candidateVersionIds, candidates.slice(0, 4).map(({ id }) => id));
  assert.equal(decision.score, 4.5);
  assert.deepEqual(decision.tags, ["hero", "clean"]);
  assert.equal(decision.note, "  保留原文  ");
  assert.equal(fixture.reviewRecords.size, 1);
  assert.equal(typeof service.updateDecision, "undefined");

  await service.appendDecision({
    projectId: "project-one",
    versionId: candidates[0].id,
    candidateVersionIds: candidates.slice(0, 2).map(({ id }) => id),
    decision: "revise",
    score: 0
  });
  assert.equal(fixture.reviewRecords.size, 2);
  assert.equal([...fixture.reviewRecords.values()][1].score, 0);

  await assert.rejects(service.appendDecision({
    projectId: "project-one", versionId: candidates[0].id,
    candidateVersionIds: candidates.slice(0, 2).map(({ id }) => id), decision: "revise"
  }), /评分/);
  await assert.rejects(service.appendDecision({
    projectId: "project-one", versionId: candidates[0].id,
    candidateVersionIds: candidates.slice(0, 2).map(({ id }) => id), decision: "revise", score: 5.1
  }), /0.*5|评分/);

  await assert.rejects(service.appendDecision({
    projectId: "project-one", versionId: candidates[0].id,
    candidateVersionIds: [candidates[0].id], decision: "approved"
  }), /2.*4|候选/);
  await assert.rejects(service.appendDecision({
    projectId: "project-one", versionId: candidates[0].id,
    candidateVersionIds: candidates.map(({ id }) => id), decision: "approved"
  }), /2.*4|候选/);
  await assert.rejects(service.appendDecision({
    projectId: "project-one", versionId: candidates[0].id,
    candidateVersionIds: [candidates[0].id, foreignVersion.id], decision: "approved"
  }), /项目/);
  await assert.rejects(service.appendDecision({
    projectId: "project-one", versionId: candidates[4].id,
    candidateVersionIds: candidates.slice(0, 2).map(({ id }) => id), decision: "approved"
  }), /候选/);
});

test("appends candidate board status history and lists only each candidate's latest state", async () => {
  const fixture = makeFixture();
  const first = await fixture.addVersion();
  const second = await fixture.addVersion();
  const service = createCreativeReviewService({
    projects: fixture.projects,
    versionService: fixture.versionService,
    reviewDecisions: fixture.reviewDecisions,
    uuid: fixture.nextId,
    now: fixture.now
  });

  const pending = await service.appendBoardRecord({ projectId: "project-one", versionId: first.id, score: 0,
    tags: ["先看构图"], notes: "待比较" });
  await service.appendBoardRecord({ projectId: "project-one", versionId: second.id, status: "selected", score: 5 });
  const selected = await service.appendBoardRecord({ projectId: "project-one", versionId: first.id, status: "selected",
    score: 4, tags: ["定稿"], notes: "入选" });
  await service.appendBoardRecord({ projectId: "project-one", versionId: first.id, status: "rejected", score: 1,
    notes: "客户改方向" });

  const board = await service.listBoard({ projectId: "project-one" });
  assert.deepEqual(board.map(({ versionId, status }) => [versionId, status]), [
    [first.id, "rejected"], [second.id, "selected"]
  ]);
  assert.deepEqual((await service.listBoard({ projectId: "project-one", status: "selected" })).map(({ versionId }) => [versionId]), [[second.id]]);
  assert.deepEqual((await service.listBoard({ projectId: "project-one", status: "pending" })).map(({ versionId }) => [versionId]), []);
  assert.deepEqual((await service.listBoard({ projectId: "project-one", status: "rejected" })).map(({ versionId }) => [versionId]), [[first.id]]);
  assert.equal(pending.score, 0);
  assert.equal(pending.status, "pending");
  assert.deepEqual(pending.tags, ["先看构图"]);
  assert.equal(selected.note, "入选");
  assert.equal(fixture.reviewRecords.size, 4);
  assert.equal(fixture.reviewRecords.get(pending.id).status, "pending");
  assert.equal((await fixture.reviewDecisions.listDecisionsByProject("project-one")).length, 4);
  assert.equal(typeof service.updateBoardRecord, "undefined");
  const reopenedService = createCreativeReviewService({
    projects: fixture.projects,
    versionService: fixture.versionService,
    reviewDecisions: fixture.reviewDecisions,
    uuid: fixture.nextId,
    now: fixture.now
  });
  assert.deepEqual((await reopenedService.listBoard({ projectId: "project-one" })).map(({ versionId, status }) => [versionId, status]), [
    [first.id, "rejected"], [second.id, "selected"]
  ]);

  await assert.rejects(service.appendBoardRecord({ projectId: "project-one", versionId: first.id, status: "archived", score: 2 }), /状态/);
  await assert.rejects(service.appendBoardRecord({ projectId: "project-one", versionId: first.id }), /评分/);
  await assert.rejects(service.appendBoardRecord({ projectId: "project-one", versionId: first.id, score: -0.1 }), /0.*5|评分/);
  await assert.rejects(service.appendBoardRecord({ projectId: "project-one", versionId: first.id, score: 5.1 }), /0.*5|评分/);
  await assert.rejects(service.appendBoardRecord({ projectId: "project-one", versionId: "missing", score: 3 }), /项目/);
  await assert.rejects(service.listBoard({ projectId: "project-one", status: "archived" }), /状态/);
  await assert.rejects(service.listBoard({ projectId: "missing-project" }), /项目/);
  assert.equal(fixture.reviewRecords.size, 4);
});

test("freezes delivery version IDs, summary, output order, and prompt privacy by default", async () => {
  const fixture = makeFixture();
  const first = await fixture.addVersion("project-one", "asset-one", "secret prompt one");
  const second = await fixture.addVersion("project-one", "asset-one", "secret prompt two");
  const service = createCreativeDeliverySetService({
    projects: fixture.projects,
    versionService: fixture.versionService,
    deliverySets: fixture.deliverySets,
    uuid: fixture.nextId,
    now: fixture.now
  });
  const saved = await service.freezeDeliverySet({
    projectId: "project-one",
    versionIds: [first.id, second.id],
    deliveryNote: "  两张候选已确认  ",
    outputOrder: [second.id, first.id]
  });

  assert.equal(saved.frozen, true);
  assert.equal(saved.status, "frozen");
  assert.deepEqual(saved.snapshot.versionIds, [first.id, second.id]);
  assert.deepEqual(saved.snapshot.summary, [
    { versionId: second.id, assetId: "asset-one", sha256: "a".repeat(64), size: 12, mimeType: "image/png" },
    { versionId: first.id, assetId: "asset-one", sha256: "a".repeat(64), size: 12, mimeType: "image/png" }
  ]);
  assert.equal(saved.snapshot.deliveryNote, "  两张候选已确认  ");
  assert.deepEqual(saved.snapshot.outputOrder, [second.id, first.id]);
  assert.deepEqual(saved.snapshot.privacy, { includePrompts: false });
  assert.equal(Object.hasOwn(saved.snapshot, "prompts"), false);
  assert.equal(Object.isFrozen(saved.snapshot), true);
  assert.equal(Object.isFrozen(saved.snapshot.versionIds), true);
  assert.equal(Object.isFrozen(saved.snapshot.summary), true);
  assert.equal(Object.isFrozen(saved.snapshot.summary[0]), true);
  assert.equal(Object.isFrozen(saved.snapshot.outputOrder), true);
  assert.equal(Object.isFrozen(saved.snapshot.privacy), true);
  assert.equal(typeof service.updateDeliverySet, "undefined");
  assert.throws(() => saved.snapshot.versionIds.push("another"), TypeError);
  await assert.rejects(fixture.deliverySets.updateDeliverySet(saved.id, saved.revision, {
    snapshot: { ...saved.snapshot, versionIds: [] }
  }), /冻结/);
  assert.deepEqual((await fixture.deliverySets.getDeliverySet(saved.id)).snapshot.versionIds, [first.id, second.id]);
});

test("rejects invalid asset summary digests, delivery notes, and output order", async () => {
  const fixture = makeFixture();
  const first = await fixture.addVersion();
  const second = await fixture.addVersion();
  const service = createCreativeDeliverySetService({
    projects: fixture.projects,
    versionService: fixture.versionService,
    deliverySets: fixture.deliverySets,
    uuid: fixture.nextId,
    now: fixture.now
  });

  fixture.versionRecords.get(first.id).assetSha256 = "not-a-sha256";
  await assert.rejects(service.freezeDeliverySet({
    projectId: "project-one", versionIds: [first.id], deliveryNote: "valid"
  }), /SHA-256|摘要格式|冻结记录/i);
  fixture.versionRecords.get(first.id).assetSha256 = "a".repeat(64);
  await assert.rejects(service.freezeDeliverySet({
    projectId: "project-one", versionIds: [first.id], deliveryNote: "x".repeat(4_001)
  }), /说明/);
  await assert.rejects(service.freezeDeliverySet({
    projectId: "project-one", versionIds: [first.id, second.id],
    outputOrder: [first.id, first.id]
  }), /顺序/);
  await assert.rejects(service.freezeDeliverySet({
    projectId: "project-one", versionIds: [first.id, "missing-version"]
  }), /版本/);
  assert.equal(fixture.deliveryRecords.size, 0);
});

test("includes prompts only when the delivery privacy setting explicitly allows them", async () => {
  const fixture = makeFixture();
  const version = await fixture.addVersion("project-one", "asset-one", "prompt text");
  const service = createCreativeDeliverySetService({
    projects: fixture.projects,
    versionService: fixture.versionService,
    deliverySets: fixture.deliverySets,
    uuid: fixture.nextId,
    now: fixture.now
  });
  const saved = await service.freezeDeliverySet({
    projectId: "project-one", versionIds: [version.id], deliveryNote: "valid",
    privacy: { includePrompts: true }
  });

  assert.deepEqual(saved.snapshot.prompts, [{ versionId: version.id, prompt: "prompt text" }]);
  assert.deepEqual(saved.snapshot.privacy, { includePrompts: true });
});
