const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const policySource = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "slicePolicy.js"), "utf8");
const toolSource = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "sliceTool.js"), "utf8");

function loadRefinementTask() {
  const messages = [];
  const taskNodes = [];
  const prompt = { value: "", dispatchEvent() {} };
  const taskNode = {
    getAttribute(name) { return name === "data-id" ? "task-1" : null; },
    closest() { return null; },
    querySelector(selector) {
      if (selector === ".task-card") return {};
      if (selector === "textarea.task-prompt") return prompt;
      return null;
    }
  };
  const addButton = { disabled: false, click() { taskNodes.push(taskNode); } };
  const document = {
    readyState: "loading",
    body: {},
    addEventListener() {},
    querySelector(selector) {
      return selector === '.canvas-toolbar button[aria-label="新增生图节点"]' ? addButton : null;
    },
    querySelectorAll(selector) { return selector === ".react-flow__node" ? taskNodes : []; }
  };
  const context = {
    document,
    chrome: { runtime: { sendMessage(message) {
      messages.push(message);
      return Promise.resolve({ accepted: true, promptPersisted: true });
    } } },
    __jsbPolicyUtils: { sanitizeFilename: (value) => String(value || "file") },
    setTimeout,
    clearTimeout,
    HTMLTextAreaElement: class HTMLTextAreaElement {},
    HTMLSelectElement: class HTMLSelectElement {},
    Event: class Event { constructor(type) { this.type = type; } }
  };
  context.global = context;
  vm.runInNewContext(policySource, context, { filename: "slicePolicy.js" });
  const instrumentedTool = toolSource.replace(
    "  global.__jsbSliceTool = api;",
    "  global.__jsbSliceTool = { ...api, createRefinementTask };"
  );
  vm.runInNewContext(instrumentedTool, context, { filename: "sliceTool.js" });
  return { tool: context.__jsbSliceTool, messages, prompt };
}

function refinementInput(template, customText) {
  return {
    template,
    customText,
    tile: { sliceNodeId: "slice-17", rect: { row: 0, column: 1, x: 50, y: 0, width: 50, height: 50 } },
    batch: { rows: 1, cols: 2, sourceWidth: 100, sourceHeight: 50, sourceNodeId: "source-9" }
  };
}

test("custom refinement sends the exact user prompt and references only its slice", async () => {
  const harness = loadRefinementTask();
  const customText = "  修复边缘细节\n保留用户写下的内容  ";
  const input = refinementInput("custom", customText);

  await harness.tool.createRefinementTask(input.tile, input.batch, "project-1", null, {
    template: input.template,
    customText: input.customText
  });

  assert.equal(harness.prompt.value, customText);
  assert.equal(harness.messages[0].prompt, customText);
  assert.deepEqual(Array.from(harness.messages[0].imageNodeIds), ["slice-17"]);
});

test("built-in refinement templates reference only the current slice", async () => {
  for (const template of ["general", "text", "artifacts", "commercialProduct", "ecommercePoster"]) {
    const harness = loadRefinementTask();
    const input = refinementInput(template, "");

    await harness.tool.createRefinementTask(input.tile, input.batch, "project-1", null, {
      template: input.template,
      customText: input.customText
    });

    assert.deepEqual(Array.from(harness.messages[0].imageNodeIds), ["slice-17"]);
    assert.equal(harness.messages[0].prompt, harness.prompt.value);
    assert.notEqual(harness.prompt.value, "");
  }
});

test("refinement panel exposes the commercial product and ecommerce poster templates", () => {
  assert.match(toolSource, /\["commercialProduct",\s*"商业商品摄影精修"\]/);
  assert.match(toolSource, /\["ecommercePoster",\s*"电商海报整体精修"\]/);
});
