const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/services/refinementCompositionBridgeService.mjs");

test("sends only the saved asset identity and verifies the matching Core receipt", async () => {
  const { createRefinementCompositionBridgeService } = await import(pathToFileURL(modulePath));
  const messages = [];
  const service = createRefinementCompositionBridgeService({
    async sendMessage(message) {
      messages.push(message);
      return { accepted: true, result: {
        status: "saved",
        compositionId: "composition-one",
        projectId: "project-one",
        sha256: "a".repeat(64)
      } };
    }
  });
  const result = await service.saveCoreComposition({
    job: { jobId: "job-one", projectId: "project-one" },
    attempt: { compositionId: "composition-one", previewAssetId: "comp-one", sha256: "a".repeat(64) },
    blob: new Blob(["png"], { type: "image/png" })
  });
  assert.deepEqual(messages, [{
    type: "WORKBENCH_SAVE_REFINEMENT_COMPOSITION",
    jobId: "job-one",
    compositionId: "composition-one",
    assetId: "comp-one",
    sha256: "a".repeat(64)
  }]);
  assert.equal(result.status, "saved");
});

test("queries the same composition receipt without sending image bytes", async () => {
  const { createRefinementCompositionBridgeService } = await import(pathToFileURL(modulePath));
  const messages = [];
  const receipt = { found: false, status: "not_found", compositionId: "composition-one" };
  const service = createRefinementCompositionBridgeService({
    async sendMessage(message) { messages.push(message); return { accepted: true, result: receipt }; }
  });
  assert.equal(await service.queryCoreComposition("job-one", "composition-one"), receipt);
  assert.deepEqual(messages, [{ type: "WORKBENCH_QUERY_REFINEMENT_COMPOSITION", jobId: "job-one", compositionId: "composition-one" }]);
});

test("rejects an unknown or mismatched save response", async () => {
  const { createRefinementCompositionBridgeService } = await import(pathToFileURL(modulePath));
  const service = createRefinementCompositionBridgeService({ async sendMessage() { return { accepted: false }; } });
  await assert.rejects(service.saveCoreComposition({
    job: { jobId: "job-one", projectId: "project-one" },
    attempt: { compositionId: "composition-one", previewAssetId: "comp-one", sha256: "a".repeat(64) },
    blob: new Blob(["png"], { type: "image/png" })
  }), /未确认/);
});
