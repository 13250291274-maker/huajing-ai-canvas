const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "sliceTool.js"), "utf8");
const backgroundSource = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "background.js"), "utf8");
const contentScriptSource = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "contentScript.js"), "utf8");
const promptEnhancerPolicySource = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "promptEnhancerPolicy.js"), "utf8");
const slicePolicySource = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "slicePolicy.js"), "utf8");
const sliceToolCssSource = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "sliceTool.css"), "utf8");

function assertNoPattern(text, pattern, description) {
  assert.equal(pattern.test(text), false, `${description} should not contain ${pattern}`);
}

class Element {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.className = "";
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = "";
    this.textContent = "";
  }

  append(...children) {
    for (const child of children) {
      if (child && typeof child === "object") child.parentElement = this;
      this.children.push(child);
    }
  }

  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }

  dispatchEvent(event) {
    this.listeners.get(event.type)?.(event);
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  get firstChild() {
    return this.children[0] || null;
  }

  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
  }

  querySelectorAll(selector) {
    const matches = [];
    const visit = (parent) => parent.children.forEach((child) => {
      if (!child || typeof child !== "object") return;
      const byClass = selector.startsWith(".") && child.className.split(/\s+/).includes(selector.slice(1));
      const dataAttribute = selector.match(/^\[data-([a-z-]+)\]$/)?.[1];
      const dataKey = dataAttribute?.split("-").map((part, index) => index === 0 ? part : `${part[0].toUpperCase()}${part.slice(1)}`).join("");
      const byData = Boolean(dataKey && child.dataset[dataKey]);
      if (byClass || byData) matches.push(child);
      visit(child);
    });
    visit(this);
    return matches;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function loadPanel() {
  const image = { currentSrc: "data:image/png;base64,AA==", src: "data:image/png;base64,AA==", naturalWidth: 100, naturalHeight: 100, alt: "source" };
  const sourceNode = {
    getAttribute(name) { return name === "data-id" ? "source-1" : null; },
    getBoundingClientRect() { return { left: 0, top: 0 }; },
    querySelectorAll() { return [image]; },
    querySelector() { return null; },
    closest(selector) { return selector === ".react-flow__node" ? this : null; }
  };
  const body = new Element("body");
  const document = {
    readyState: "loading",
    body,
    documentElement: body,
    addEventListener() {},
    removeEventListener() {},
    querySelector(selector) {
      if (selector === "[data-jsb-slice-panel]") return body.querySelector(selector);
      return null;
    },
    querySelectorAll(selector) {
      return selector === ".react-flow__node.selected" || selector === ".react-flow__node.react-flow__node-selected"
        ? [sourceNode]
        : [];
    },
    createElement(tagName) { return new Element(tagName); }
  };
  const context = {
    document,
    location: { search: "" },
    __jsbSlicePolicy: {
      normalizeGrid(rows, columns) {
        const rowCount = Number(rows);
        const columnCount = Number(columns);
        return Number.isInteger(rowCount) && rowCount > 0 && Number.isInteger(columnCount) && columnCount > 0
          ? { rows: rowCount, cols: columnCount, count: rowCount * columnCount }
          : null;
      },
      normalizeOutputOptions(options) { return { ...options, enabled: options.exportZip || options.createNodes }; },
      normalizeRefinementGrid(rows, columns) { return this.normalizeGrid(rows, columns); }
    },
    __jsbSliceBatchPolicy: { resolveProjectId: () => "project-1" },
    __jsbToast() {},
    setTimeout,
    clearTimeout
  };
  context.global = context;
  vm.runInNewContext(source, context, { filename: "sliceTool.js" });
  return { tool: context.__jsbSliceTool, body };
}

test("AI refinement panel has no mirror prompt review toggle or pathway", () => {
  const { tool, body } = loadPanel();
  tool.openPanel();

  const panel = body.querySelector("[data-jsb-slice-panel]");
  assert.ok(panel, "the slice panel should be present");
  assert.equal(panel.querySelector("[data-jsb-slice-review]"), null);
  assert.doesNotMatch(source, /activeSlicePromptReviews|SLICE_PROMPT_REVIEW_TIMEOUT_MS|requestSlicePromptReview|openSlicePromptReview|sliceReview|PROMPT_ENHANCEMENT_RESULT|reviewPrompts|reviewedPrompts|reviewedPrompt|data-jsb-slice-review|jsb-slice-prompt-review|镜像预审|提示词预审/);
});

test("sliceReview-only handlers, policies, and modal styles are removed", () => {
  assertNoPattern(backgroundSource, /loadSliceReviewSourceImage|SLICE_REVIEW_MODE|collect\.slice-review-source/, "background");
  assertNoPattern(contentScriptSource, /options\.mode === "sliceReview"|slice_review_image_returned/, "content script");
  assertNoPattern(promptEnhancerPolicySource, /SLICE_REVIEW_MODE|sliceReview/, "prompt enhancer policy");
  assertNoPattern(slicePolicySource, /parseSlicePromptReview|buildReviewedSlicePrompt/, "slice policy");
  assertNoPattern(sliceToolCssSource, /\.jsb-slice-prompt-review/, "slice tool styles");
});

test("AI refinement runs the existing crop, per-tile task, and stitch path directly", () => {
  const runStart = source.indexOf("    ui.run.onclick = async () => {");
  const cropStart = source.indexOf("        const rendered = await renderSlices(plan.current, plan.grid.rows, plan.grid.cols, signal, plan.overlap);", runStart);
  const nodesStart = source.indexOf("          const sliceNodeIds = await insertFilesAsNodes(plan.current, rendered.files, signal, refinementLayout, false);", cropStart);
  const taskStart = source.indexOf("          const taskCount = await createRefinementBatch(plan.current, rendered, sliceNodeIds, operation, plan.refinementPromptOptions, refinementLayout);", nodesStart);
  assert.ok(runStart >= 0 && cropStart > runStart && nodesStart > cropStart && taskStart > nodesStart);

  assert.match(source, /async function createRefinementTask\(tile, batch, projectId, signal, refinementPromptOptions = \{\}, taskPoint = null, taskFlowPoint = null\) \{/);
  assert.match(source, /const refinementPrompt = policy\.buildRefinementPrompt\(refinementPromptOptions\);/);

  const resultPathStart = source.indexOf("  async function refreshBatchTile(state, tile) {");
  const resultPathEnd = source.indexOf("  async function retryBatchRead(state) {", resultPathStart);
  const resultPath = source.slice(resultPathStart, resultPathEnd);
  assert.match(resultPath, /else if \(resolution\.kind === "ready"\) \{[\s\S]*?await stitchBatch\(state\);/);
});
