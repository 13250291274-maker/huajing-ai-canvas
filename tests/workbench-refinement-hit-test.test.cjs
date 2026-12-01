const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const moduleUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/refinementHitTest.mjs")).href;

test("clientToImagePoint maps viewport point across scaled container accurately", async () => {
  const { clientToImagePoint } = await import(moduleUrl);
  const pt = clientToImagePoint({
    clientX: 250,
    clientY: 175,
    rect: { left: 100, top: 50, width: 200, height: 200 },
    imageWidth: 1000,
    imageHeight: 1000
  });
  assert.deepEqual(pt, { x: 750, y: 625 });
  assert.equal(clientToImagePoint({
    clientX: 50, clientY: 60, rect: { left: 100, top: 50, width: 200, height: 200 }, imageWidth: 1000, imageHeight: 1000
  }), null);
});

test("hitTestRefinementTile resolves grid tile and ignores original-* protected tiles in selection mode", async () => {
  const { hitTestRefinementTile, buildSeamOverlayGeometry } = await import(moduleUrl);
  const gridJob = { kind: "grid", sourceWidth: 1000, sourceHeight: 1000 };
  const gridTiles = [
    { tileId: "r1c1", status: "completed", selectedForRun: true, coreRect: { x: 0, y: 0, width: 500, height: 1000 } },
    { tileId: "r1c2", status: "failed", selectedForRun: true, coreRect: { x: 500, y: 0, width: 500, height: 1000 } }
  ];
  assert.equal(hitTestRefinementTile({ x: 600, y: 100, job: gridJob, tiles: gridTiles })?.tileId, "r1c2");

  const selectionJob = { kind: "selection", sourceWidth: 1000, sourceHeight: 1000, selectionRect: { x: 200, y: 200, width: 300, height: 300 } };
  const selectionTiles = [
    { tileId: "original-top", status: "completed", selectedForRun: true, coreRect: { x: 0, y: 0, width: 1000, height: 200 } },
    { tileId: "selection", status: "completed", selectedForRun: true, coreRect: { x: 200, y: 200, width: 300, height: 300 } }
  ];
  assert.equal(hitTestRefinementTile({ x: 100, y: 50, job: selectionJob, tiles: selectionTiles }), null);
  assert.equal(hitTestRefinementTile({ x: 250, y: 250, job: selectionJob, tiles: selectionTiles })?.tileId, "selection");

  const overlay = buildSeamOverlayGeometry({ job: selectionJob, tiles: selectionTiles });
  assert.equal(overlay.blocks.length, 1);
  assert.equal(overlay.blocks[0].tileId, "selection");
  assert.equal(overlay.blocks[0].rerunAllowed, true);
});
