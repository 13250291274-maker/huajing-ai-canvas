const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "renderer", "canvas", "slicePolicy.js");
const source = fs.readFileSync(sourcePath, "utf8");

function loadPolicy() {
  const context = {
    __jsbPolicyUtils: { sanitizeFilename: (value) => String(value || "file") },
  };
  vm.runInNewContext(source, context, { filename: "slicePolicy.js" });
  assert.ok(context.__jsbSlicePolicy, "slice policy must be loaded");
  return context.__jsbSlicePolicy;
}

function makeTiles(policy, width, height, rows, columns, scale) {
  return policy.buildSliceRects(width, height, rows, columns).map((rect) => ({
    row: rect.row,
    column: rect.column,
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    resultWidth: rect.width * scale,
    resultHeight: rect.height * scale,
  }));
}

function buildTestRefinementPrompt(policy, overrides = {}) {
  return policy.buildRefinementPrompt({
    row: 1,
    column: 2,
    rows: 3,
    columns: 4,
    rect: { x: 120, y: 60, width: 120, height: 60 },
    sourceWidth: 480,
    sourceHeight: 180,
    ...overrides,
  });
}

test("refinement grid accepts at most 16 cells while ordinary slicing remains 10 by 10", () => {
  const policy = loadPolicy();

  assert.equal(policy.normalizeRefinementGrid?.(1, 1)?.count, 1);
  assert.equal(policy.normalizeRefinementGrid?.(10, 1)?.count, 10);
  assert.equal(policy.normalizeRefinementGrid?.(4, 4)?.count, 16);
  assert.equal(policy.normalizeRefinementGrid?.(10, 2), null);
  assert.equal(policy.normalizeRefinementGrid?.(0, 1), null);
  assert.equal(policy.normalizeRefinementGrid?.(1, 11), null);
  assert.equal(policy.normalizeRefinementGrid?.(2.5, 2), null);
  assert.equal(policy.normalizeGrid(10, 10).count, 100);
});

test("built-in refinement prompts stay concise and describe only the current slice", () => {
  const policy = loadPolicy();
  const prompts = ["general", "text", "artifacts", "commercialProduct", "ecommercePoster"].map((template) =>
    buildTestRefinementPrompt(policy, { template })
  );

  for (const prompt of prompts) {
    assert.equal(typeof prompt, "string");
    assert.match(prompt, /当前切片/);
    assert.match(prompt, /边界.*构图/);
    assert.doesNotMatch(prompt, /整张原图|参考图|源图尺寸|裁切范围|x=|y=/);
  }
});

test("default refinement prompt uses the general high-definition template", () => {
  const policy = loadPolicy();
  const defaultPrompt = buildTestRefinementPrompt(policy);
  const explicitGeneralPrompt = buildTestRefinementPrompt(policy, { template: "general" });

  assert.equal(defaultPrompt, explicitGeneralPrompt);
  assert.match(defaultPrompt, /保守提升当前切片的清晰度与细节/);
});

test("built-in refinement templates preserve their distinct conservative goals", () => {
  const policy = loadPolicy();
  const generalPrompt = buildTestRefinementPrompt(policy, { template: "general" });
  const textPrompt = buildTestRefinementPrompt(policy, { template: "text" });
  const blemishPrompt = buildTestRefinementPrompt(policy, { template: "artifacts" });

  assert.match(generalPrompt, /保守提升当前切片的清晰度与细节/);
  assert.match(textPrompt, /仅改善当前切片中已有文字的清晰度与笔画完整性/);
  assert.match(textPrompt, /逐字保留原文/);
  assert.match(textPrompt, /不得改写、增删、补写或重新排版文字/);
  assert.match(blemishPrompt, /仅修复当前切片中明确可见的局部错误或瑕疵/);
  assert.match(blemishPrompt, /不确定时保持原样/);
  assert.notEqual(generalPrompt, textPrompt);
  assert.notEqual(textPrompt, blemishPrompt);
  assert.notEqual(generalPrompt, blemishPrompt);
});

test("text refinement repairs only clearly recoverable glyphs while preserving wording and line breaks", () => {
  const policy = loadPolicy();
  const textPrompt = buildTestRefinementPrompt(policy, { template: "text" });

  assert.match(textPrompt, /明显模糊或错乱/);
  assert.match(textPrompt, /可见笔画.*上下文/);
  assert.match(textPrompt, /保持原有措辞和换行/);
  assert.match(textPrompt, /无法可靠辨认时.*不猜测.*品牌名、数字或文案/);
  assert.match(textPrompt, /不得改写、增删、补写或重新排版文字/);
});

test("commercial product and ecommerce poster templates focus on their requested retouch goals", () => {
  const policy = loadPolicy();
  const productPrompt = buildTestRefinementPrompt(policy, { template: "commercialProduct" });
  const posterPrompt = buildTestRefinementPrompt(policy, { template: "ecommercePoster" });

  assert.match(productPrompt, /商业级修饰/);
  assert.match(productPrompt, /材质与细节/);
  assert.match(productPrompt, /光线、反射和阴影/);
  assert.match(productPrompt, /轻微.*瑕疵/);
  assert.match(productPrompt, /商品几何形状、位置、取景构图和品牌标识不变/);

  assert.match(posterPrompt, /电商海报/);
  assert.match(posterPrompt, /清晰度和文字可读性/);
  assert.match(posterPrompt, /版式、全部文案、Logo、信息层级和字体/);
  assert.match(posterPrompt, /不新增、改写或删除任何元素/);
});

test("custom refinement prompt is forwarded verbatim without generated constraints", () => {
  const policy = loadPolicy();
  const customText = "  重点修复蓝色招牌边缘细节\n保留原始色彩  ";
  const prompt = buildTestRefinementPrompt(policy, { template: "custom", customText });

  assert.equal(prompt, customText);
});

test("empty custom refinement goal falls back to the general template", () => {
  const policy = loadPolicy();
  const defaultPrompt = buildTestRefinementPrompt(policy);
  const emptyCustomPrompt = buildTestRefinementPrompt(policy, { template: "custom", customText: " \n  " });

  assert.equal(emptyCustomPrompt, defaultPrompt);
  assert.match(emptyCustomPrompt, /保守提升当前切片的清晰度与细节/);
});

test("stitch layout places returned images on the original grid at their actual common scale", () => {
  const policy = loadPolicy();
  const tiles = makeTiles(policy, 101, 99, 2, 3, 2);
  const layout = policy.buildStitchLayout?.(tiles);

  assert.equal(layout?.ok, true);
  assert.equal(layout.rows, 2);
  assert.equal(layout.columns, 3);
  assert.equal(layout.scale, 2);
  assert.equal(layout.width, 202);
  assert.equal(layout.height, 198);
  assert.deepEqual(JSON.parse(JSON.stringify(layout.tiles)), [
    { row: 0, column: 0, x: 0, y: 0, width: 66, height: 98 },
    { row: 0, column: 1, x: 66, y: 0, width: 66, height: 98 },
    { row: 0, column: 2, x: 132, y: 0, width: 70, height: 98 },
    { row: 1, column: 0, x: 0, y: 98, width: 66, height: 100 },
    { row: 1, column: 1, x: 66, y: 98, width: 66, height: 100 },
    { row: 1, column: 2, x: 132, y: 98, width: 70, height: 100 },
  ]);
});

test("stitch layout requires confirmation before correcting a small result size difference", () => {
  const policy = loadPolicy();
  const tiles = makeTiles(policy, 100, 100, 2, 2, 2);
  tiles[2].resultWidth += 4;

  const layout = policy.buildStitchLayout?.(tiles);

  assert.equal(layout?.ok, false);
  assert.equal(layout?.code, "minor_resize_confirmation_required");
  assert.equal(layout?.requiresResizeConfirmation, true);
  assert.deepEqual(JSON.parse(JSON.stringify(layout?.resizeAdjustments)), [{
    row: 1,
    column: 0,
    resultWidth: 104,
    resultHeight: 100,
    targetWidth: 100,
    targetHeight: 100,
    differenceWidth: 4,
    differenceHeight: 0
  }]);

  const confirmedLayout = policy.buildStitchLayout?.(tiles, { allowMinorResize: true });
  assert.equal(confirmedLayout?.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(confirmedLayout?.tiles[2])), {
    row: 1,
    column: 0,
    x: 0,
    y: 100,
    width: 100,
    height: 100
  });
});

test("stitch layout rejects a result size difference above four pixels per dimension", () => {
  const policy = loadPolicy();
  const tiles = makeTiles(policy, 100, 100, 2, 2, 2);
  tiles[2].resultWidth += 5;

  const layout = policy.buildStitchLayout?.(tiles);

  assert.equal(layout?.ok, false);
  assert.equal(layout?.code, "incompatible_scale");
  assert.equal(layout.row, 1);
  assert.equal(layout.column, 0);
  assert.match(layout.reason, /超过 4 ?px\/边/);
});

test("stitch layout rounds shared fractional grid boundaries before confirming a minor resize", () => {
  const policy = loadPolicy();
  const scaleNumerator = 913;
  const scaleDenominator = 342;
  const boundary = (position) => Math.round(position * scaleNumerator / scaleDenominator);
  const tiles = policy.buildSliceRects(684, 682, 2, 2).map((rect) => {
    const targetWidth = boundary(rect.x + rect.width) - boundary(rect.x);
    const targetHeight = boundary(rect.y + rect.height) - boundary(rect.y);
    const mismatch = rect.row === 0 && rect.column === 1;
    return {
      row: rect.row,
      column: rect.column,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      resultWidth: targetWidth + (mismatch ? 4 : 0),
      resultHeight: targetHeight + (mismatch ? 4 : 0)
    };
  });

  const layout = policy.buildStitchLayout(tiles);
  assert.equal(layout.code, "minor_resize_confirmation_required");
  assert.deepEqual(JSON.parse(JSON.stringify(layout.resizeAdjustments)), [{
    row: 0,
    column: 1,
    resultWidth: 917,
    resultHeight: 914,
    targetWidth: 913,
    targetHeight: 910,
    differenceWidth: 4,
    differenceHeight: 4
  }]);

  const confirmedLayout = policy.buildStitchLayout(tiles, { allowMinorResize: true });
  assert.equal(confirmedLayout.ok, true);
  assert.equal(confirmedLayout.width, 1826);
  assert.equal(confirmedLayout.height, 1821);
  assert.deepEqual(JSON.parse(JSON.stringify(confirmedLayout.tiles)), [
    { row: 0, column: 0, x: 0, y: 0, width: 913, height: 910 },
    { row: 0, column: 1, x: 913, y: 0, width: 913, height: 910 },
    { row: 1, column: 0, x: 0, y: 910, width: 913, height: 911 },
    { row: 1, column: 1, x: 913, y: 910, width: 913, height: 911 }
  ]);
});

test("stitch layout rejects missing grid positions with the missing row and column", () => {
  const policy = loadPolicy();
  const tiles = makeTiles(policy, 100, 100, 2, 2, 2).filter((tile) => tile.row !== 1 || tile.column !== 1);

  const layout = policy.buildStitchLayout?.(tiles);

  assert.equal(layout?.ok, false);
  assert.equal(layout.row, 1);
  assert.equal(layout.column, 1);
  assert.match(layout.reason, /缺少|不存在/);
});
