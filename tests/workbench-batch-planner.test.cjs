const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const plannerPath = path.join(root, "renderer", "canvas", "workbench", "domain", "batchPlanner.mjs");
require(path.join(root, "renderer", "canvas", "batchCreatePolicy.js"));
const batchCreatePolicy = globalThis.__jsbBatchCreatePolicy;

async function createBatchPlan(input) {
  assert.equal(fs.existsSync(plannerPath), true, "the batch planner module must exist");
  const { createBatchPlan: createPlan } = await import(pathToFileURL(plannerPath));
  return createPlan(input);
}

test("pair mode broadcasts single values and applies the existing ratio allowlist", async () => {
  const plan = await createBatchPlan({
    promptTemplate: "{{产品}} - {{风格}} - {{比例}}",
    variables: [
      { name: "产品", values: ["杯子", "茶壶"] },
      { name: "风格", values: ["北欧"] },
      { name: "比例", values: ["1:1", "16:9"] }
    ],
    mode: "pair",
    repeatCount: 1,
    referenceAssetIds: [],
    availableReferenceAssetIds: []
  });

  assert.equal(plan.valid, true);
  assert.deepEqual(plan.items.map(({ ordinal, prompt, aspectRatio }) => ({ ordinal, prompt, aspectRatio })), [
    { ordinal: 1, prompt: "杯子 - 北欧 - 1:1", aspectRatio: "1:1" },
    { ordinal: 2, prompt: "茶壶 - 北欧 - 16:9", aspectRatio: "16:9" }
  ]);
  assert.deepEqual(plan.errors, []);
});

test("combine mode preserves Cartesian order and repeats each combination consecutively", async () => {
  const plan = await createBatchPlan({
    promptTemplate: "{{产品}}/{{风格}}",
    variables: [
      { name: "产品", values: ["A", "B"] },
      { name: "风格", values: ["x", "y"] }
    ],
    mode: "combine",
    repeatCount: 2
  });

  assert.equal(plan.valid, true);
  assert.deepEqual(plan.items.map(({ ordinal, combinationOrdinal, repeatOrdinal, prompt, aspectRatio }) => ({
    ordinal, combinationOrdinal, repeatOrdinal, prompt, aspectRatio
  })), [
    { ordinal: 1, combinationOrdinal: 1, repeatOrdinal: 1, prompt: "A/x", aspectRatio: "auto" },
    { ordinal: 2, combinationOrdinal: 1, repeatOrdinal: 2, prompt: "A/x", aspectRatio: "auto" },
    { ordinal: 3, combinationOrdinal: 2, repeatOrdinal: 1, prompt: "A/y", aspectRatio: "auto" },
    { ordinal: 4, combinationOrdinal: 2, repeatOrdinal: 2, prompt: "A/y", aspectRatio: "auto" },
    { ordinal: 5, combinationOrdinal: 3, repeatOrdinal: 1, prompt: "B/x", aspectRatio: "auto" },
    { ordinal: 6, combinationOrdinal: 3, repeatOrdinal: 2, prompt: "B/x", aspectRatio: "auto" },
    { ordinal: 7, combinationOrdinal: 4, repeatOrdinal: 1, prompt: "B/y", aspectRatio: "auto" },
    { ordinal: 8, combinationOrdinal: 4, repeatOrdinal: 2, prompt: "B/y", aspectRatio: "auto" }
  ]);
  assert.ok(plan.items.every((item) => !Object.hasOwn(item, "taskId") && !Object.hasOwn(item, "id")));
});

test("invalid pair lengths and empty required values block item creation", async () => {
  const unequal = await createBatchPlan({
    promptTemplate: "{{产品}} {{风格}}",
    variables: [
      { name: "产品", values: ["A", "B"] },
      { name: "风格", values: ["x", "y", "z"] }
    ],
    mode: "pair"
  });
  assert.equal(unequal.items.length, 0);
  assert.ok(unequal.errors.some(({ code }) => code === "PAIR_LENGTH_MISMATCH"));

  const empty = await createBatchPlan({
    promptTemplate: "{{产品}}",
    variables: [{ name: "产品", values: [" "] }],
    mode: "pair"
  });
  assert.equal(empty.items.length, 0);
  assert.ok(empty.errors.some(({ code }) => code === "EMPTY_REQUIRED_VALUE"));

  const invalidMode = await createBatchPlan({
    promptTemplate: "{{产品}}",
    variables: [{ name: "产品", values: ["A"] }],
    mode: "guess"
  });
  assert.equal(invalidMode.items.length, 0);
  assert.ok(invalidMode.errors.some(({ code }) => code === "INVALID_MODE"));
});

test("unknown and unmatched placeholders block the plan", async () => {
  const plan = await createBatchPlan({
    promptTemplate: "{{产品}} {{款式}} {{未闭合 }} 额外}}",
    variables: [{ name: "产品", values: ["A"] }],
    mode: "pair"
  });
  assert.equal(plan.items.length, 0);
  assert.ok(plan.errors.some(({ code }) => code === "UNKNOWN_PLACEHOLDER"));
  assert.ok(plan.errors.some(({ code }) => code === "UNMATCHED_PLACEHOLDER"));
});

test("missing reference assets and unsupported ratios block creation", async () => {
  const missingReference = await createBatchPlan({
    promptTemplate: "{{产品}}",
    variables: [{ name: "产品", values: ["A"] }],
    mode: "pair",
    referenceAssetIds: ["asset-ok", "asset-missing"],
    availableReferenceAssetIds: ["asset-ok"]
  });
  assert.equal(missingReference.items.length, 0);
  assert.ok(missingReference.errors.some(({ code, assetId }) => code === "MISSING_REFERENCE_ASSET" && assetId === "asset-missing"));

  const invalidReference = await createBatchPlan({
    promptTemplate: "{{产品}}",
    variables: [{ name: "产品", values: ["A"] }],
    mode: "pair",
    referenceAssetIds: ["", null]
  });
  assert.equal(invalidReference.items.length, 0);
  assert.ok(invalidReference.errors.some(({ code }) => code === "INVALID_REFERENCE_ASSET_ID"));

  const badRatio = await createBatchPlan({
    promptTemplate: "比例 {{比例}}",
    variables: [{ name: "比例", values: ["2:1"] }],
    mode: "pair"
  });
  assert.equal(badRatio.items.length, 0);
  assert.ok(badRatio.errors.some(({ code }) => code === "INVALID_ASPECT_RATIO"));
  assert.ok(batchCreatePolicy.ASPECT_RATIO_VALUES.includes("21:9"));
});

test("the default item limit rejects instead of truncating and explicit limits are bounded", async () => {
  const values = Array.from({ length: 201 }, (_, index) => `item-${index + 1}`);
  const defaults = { promptTemplate: "{{项目}}", variables: [{ name: "项目", values }], mode: "pair" };
  const overDefault = await createBatchPlan(defaults);
  assert.equal(overDefault.items.length, 0);
  assert.equal(overDefault.plannedCount, 201);
  assert.ok(overDefault.errors.some(({ code }) => code === "MAX_ITEMS_EXCEEDED"));

  const override = await createBatchPlan({ ...defaults, maxItems: 250 });
  assert.equal(override.valid, true);
  assert.equal(override.items.length, 201);

  const invalidOverride = await createBatchPlan({ ...defaults, maxItems: 1001 });
  assert.equal(invalidOverride.items.length, 0);
  assert.ok(invalidOverride.errors.some(({ code }) => code === "INVALID_MAX_ITEMS"));
});

test("the plan is deeply frozen and remains JSON serializable", async () => {
  const plan = await createBatchPlan({
    promptTemplate: "{{产品}}",
    variables: [{ name: "产品", values: ["A"] }],
    mode: "combine",
    referenceAssetIds: ["asset-1"],
    availableReferenceAssetIds: ["asset-1"]
  });

  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.items), true);
  assert.equal(Object.isFrozen(plan.items[0]), true);
  assert.equal(Object.isFrozen(plan.items[0].variables), true);
  assert.equal(Object.isFrozen(plan.items[0].referenceAssetIds), true);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan);
});
