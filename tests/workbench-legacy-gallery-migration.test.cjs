"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "domain", "legacyGalleryMigration.mjs");

test("legacy stars map only to a unique visible result in the current project", async () => {
  const { matchLegacyGalleryStars } = await import(pathToFileURL(modulePath));
  const result = matchLegacyGalleryStars({
    stars: ["blob:old-result", "blob:gone", "blob:ambiguous"],
    project: {
      id: "project-1",
      graph: { nodes: [
        { id: "result-1", kind: "result", assetId: "asset-1" },
        { id: "task-1", kind: "task" },
        { id: "result-2", kind: "result", assetId: "asset-2" }
      ] }
    },
    visibleImages: [
      { nodeId: "result-1", src: "blob:old-result" },
      { nodeId: "result-2", src: "blob:ambiguous" },
      { nodeId: "result-1", src: "blob:ambiguous" },
      { nodeId: "task-1", src: "blob:task-image" },
      { nodeId: "missing-node", src: "blob:orphan" }
    ]
  });

  assert.deepEqual(result.matches, [{ url: "blob:old-result", projectId: "project-1", resultId: "result-1" }]);
  assert.deepEqual(result.unresolved, ["blob:gone", "blob:ambiguous"]);
});

test("malformed old star entries are preserved without becoming result identities", async () => {
  const { matchLegacyGalleryStars } = await import(pathToFileURL(modulePath));
  const result = matchLegacyGalleryStars({ stars: [null, 4, ""], project: null, visibleImages: [] });

  assert.deepEqual(result.matches, []);
  assert.deepEqual(result.unresolved, [null, 4, ""]);
});
