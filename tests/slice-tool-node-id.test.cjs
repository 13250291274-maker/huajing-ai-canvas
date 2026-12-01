const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "sliceTool.js"), "utf8");

function sourceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected sliceTool to contain ${startMarker.trim()}`);
  return source.slice(start, end);
}

const testedFunctions = [
  sourceBetween("  function nodeKey(", "\n  function selectedNodes()"),
  sourceBetween("  function createDropEvent(", "\n  function waitForNewImageNode("),
  sourceBetween("  function waitForNewImageNode(", "\n  function viewportTransform()"),
  sourceBetween("  async function insertFilesAsNodes(", "\n  function taskNodes()")
].join("\n");

function makeNode(attributes = {}, wrapper = null) {
  const node = {
    getAttribute(name) { return attributes[name] || null; },
    closest(selector) { return selector === ".react-flow__node" ? wrapper : null; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 }; }
  };
  return node;
}

function makeHarness(onDrop) {
  const mediaNodes = [];
  const flowNodes = [];
  let focusCalls = 0;
  const stage = { dispatchEvent(event) { onDrop({ event, mediaNodes, flowNodes }); } };
  const document = {
    body: {},
    querySelector(selector) { return selector === ".flow-stage" ? stage : null; },
    querySelectorAll(selector) {
      if (selector === ".media-node:not(.result-node)") return mediaNodes;
      if (selector === ".react-flow__node") return flowNodes;
      return [];
    }
  };
  const browserWindow = {
    document,
    DataTransfer: class { constructor() { this.items = { add() {} }; } },
    DragEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    MutationObserver: class { constructor(callback) { this.callback = callback; } observe() {} disconnect() {} },
    setTimeout,
    clearTimeout
  };
  const context = {
    global: browserWindow,
    DataTransfer: browserWindow.DataTransfer,
    NODE_WAIT_MS: 10000,
    NODE_WIDTH: 320,
    NODE_HEIGHT: 240,
    NODE_GAP_X: 360,
    NODE_GAP_Y: 280,
    planSliceLayoutForSource(_source, files) {
      return { tiles: files.map((file, fileIndex) => ({ fileIndex, slicePoint: { x: 10 + fileIndex * 360, y: 20 } })) };
    },
    focusSliceLayout() { focusCalls += 1; }
  };
  vm.runInNewContext(`${testedFunctions}\nglobalThis.insertFilesAsNodes = insertFilesAsNodes`, context);
  return { insertFilesAsNodes: context.insertFilesAsNodes, mediaNodes, flowNodes, get focusCalls() { return focusCalls; } };
}

function sliceFile() {
  return { file: {}, rect: { column: 0, row: 0 } };
}

test("resolves a dropped media node ID from its React Flow wrapper", async () => {
  const harness = makeHarness(({ mediaNodes, flowNodes }) => {
    const wrapper = makeNode({ "data-id": "slice-wrapper-id" });
    wrapper.closest = () => wrapper;
    const media = makeNode({}, wrapper);
    flowNodes.push(wrapper);
    mediaNodes.push(media);
  });

  const nodeIds = await harness.insertFilesAsNodes({ node: makeNode() }, [sliceFile()]);

  assert.deepEqual(Array.from(nodeIds), ["slice-wrapper-id"]);
  assert.equal(harness.focusCalls, 1, "the completed slice layout should receive focus once");
});

test("continues to resolve a node ID stored directly on the media element", async () => {
  const harness = makeHarness(({ mediaNodes }) => {
    mediaNodes.push(makeNode({ "data-nodeid": "slice-direct-id" }));
  });

  const nodeIds = await harness.insertFilesAsNodes({ node: makeNode() }, [sliceFile()]);

  assert.deepEqual(Array.from(nodeIds), ["slice-direct-id"]);
});

test("skips an ID-less media element and waits for the newly rendered node with an ID", async () => {
  const harness = makeHarness(({ mediaNodes, flowNodes }) => {
    mediaNodes.push(makeNode());
    const wrapper = makeNode({ "data-nodeid": "slice-after-idless" });
    wrapper.closest = () => wrapper;
    flowNodes.push(wrapper);
    mediaNodes.push(makeNode({}, wrapper));
  });

  const nodeIds = await harness.insertFilesAsNodes({ node: makeNode() }, [sliceFile()]);

  assert.deepEqual(Array.from(nodeIds), ["slice-after-idless"]);
});
