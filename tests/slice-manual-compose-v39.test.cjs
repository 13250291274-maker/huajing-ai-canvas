const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const policyPath = path.join(__dirname, "..", "renderer", "canvas", "slicePolicy.js");
const sliceToolPath = path.join(__dirname, "..", "renderer", "canvas", "sliceTool.js");

function loadPolicy() {
  const source = fs.readFileSync(policyPath, "utf8");
  const context = { __jsbPolicyUtils: { sanitizeFilename: (value) => String(value || "file") } };
  vm.runInNewContext(source, context, { filename: "slicePolicy.js" });
  return context.__jsbSlicePolicy;
}

function createPixelCanvas() {
  let width = 0;
  let height = 0;
  let buffer = new Uint8ClampedArray(0);
  let clipRect = null;
  const draws = [];

  function fillRectPixels(x, y, w, h, rgba) {
    const x0 = Math.max(0, clipRect ? Math.max(Math.round(x), clipRect.x) : Math.round(x));
    const y0 = Math.max(0, clipRect ? Math.max(Math.round(y), clipRect.y) : Math.round(y));
    const x1 = Math.min(width, clipRect ? Math.min(Math.round(x + w), clipRect.x + clipRect.w) : Math.round(x + w));
    const y1 = Math.min(height, clipRect ? Math.min(Math.round(y + h), clipRect.y + clipRect.h) : Math.round(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const i = 4 * (py * width + px);
        buffer[i] = rgba[0];
        buffer[i + 1] = rgba[1];
        buffer[i + 2] = rgba[2];
        buffer[i + 3] = rgba[3];
      }
    }
  }

  const context2d = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low",
    save() {},
    restore() { clipRect = null; },
    beginPath() {},
    rect(x, y, w, h) { clipRect = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }; },
    clip() {},
    clearRect(x, y, w, h) { fillRectPixels(x, y, w, h, [0, 0, 0, 0]); },
    drawImage(image, x, y, w, h) {
      draws.push([image.id, x, y, w, h]);
      const drawW = w === undefined ? image.width : w;
      const drawH = h === undefined ? image.height : h;
      fillRectPixels(x, y, drawW, drawH, image.rgba || [120, 120, 120, 255]);
    },
    getImageData(x, y, w, h) {
      const rx = Math.round(x), ry = Math.round(y), rw = Math.round(w), rh = Math.round(h);
      const data = new Uint8ClampedArray(rw * rh * 4);
      for (let py = 0; py < rh; py += 1) {
        for (let px = 0; px < rw; px += 1) {
          const src = 4 * ((ry + py) * width + (rx + px));
          const dst = 4 * (py * rw + px);
          data[dst] = buffer[src];
          data[dst + 1] = buffer[src + 1];
          data[dst + 2] = buffer[src + 2];
          data[dst + 3] = buffer[src + 3];
        }
      }
      return { width: rw, height: rh, data };
    },
    putImageData(imageData, x, y) {
      const rx = Math.round(x), ry = Math.round(y);
      for (let py = 0; py < imageData.height; py += 1) {
        for (let px = 0; px < imageData.width; px += 1) {
          const src = 4 * (py * imageData.width + px);
          const dst = 4 * ((ry + py) * width + (rx + px));
          buffer[dst] = imageData.data[src];
          buffer[dst + 1] = imageData.data[src + 1];
          buffer[dst + 2] = imageData.data[src + 2];
          buffer[dst + 3] = imageData.data[src + 3];
        }
      }
    }
  };

  const canvas = {
    get width() { return width; },
    set width(value) { width = value; buffer = new Uint8ClampedArray(Math.max(0, width * height * 4)); },
    get height() { return height; },
    set height(value) { height = value; buffer = new Uint8ClampedArray(Math.max(0, width * height * 4)); },
    getContext() { return context2d; },
    pixelAt(x, y) {
      const i = 4 * (y * width + x);
      return [buffer[i], buffer[i + 1], buffer[i + 2], buffer[i + 3]];
    }
  };
  return { canvas, context2d, draws };
}

function loadEnhancedManualRenderer(imageDefs) {
  const source = fs.readFileSync(sliceToolPath, "utf8");
  const start = source.indexOf("  async function renderManualCompose(");
  const end = source.indexOf("\n  function triggerDownload(", start);
  assert.ok(start >= 0 && end > start, "renderManualCompose must exist");
  const { canvas, context2d, draws } = createPixelCanvas();
  const confirmMessages = [];
  const context = {
    BATCH_CANVAS_EXPORT_TIMEOUT_MS: 60000,
    Blob,
    Uint8Array,
    File: class extends Blob {
      constructor(parts, name, options) { super(parts, options); this.name = name; }
    },
    __jsbSlicePolicy: loadPolicy(),
    __jsbPolicyUtils: { sanitizeFilename: (value) => value },
    document: { createElement(tag) { assert.equal(tag, "canvas"); return canvas; } },
    async readSourceBlob(src) { return new Blob([src]); },
    async decodeImage(blob) {
      const id = await blob.text();
      const def = imageDefs[id];
      return { id, width: def.width, height: def.height, rgba: def.rgba, closed: false, close() { this.closed = true; } };
    },
    confirm(message) { confirmMessages.push(message); return true; },
    throwIfAborted() {},
    async canvasBlob(_canvas, mimeType) { return new Blob(["png"], { type: mimeType }); },
    timestamp() { return "stamp"; }
  };
  context.global = context;
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.api = renderManualCompose`, context);
  return { renderManualCompose: context.api, canvas, context2d, draws, confirmMessages };
}

test("filename auto-grid recognizes Huajing slice names with external upscaler suffixes and ignores dates", () => {
  const policy = loadPolicy();

  assert.equal(policy.parseSliceCoordsFromTitle("photo-2026-12-23.png"), null);
  assert.deepEqual(JSON.parse(JSON.stringify(policy.parseSliceCoordsFromTitle("2026-12-23-01-02_2x.png"))), { row: 0, column: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(policy.parseSliceCoordsFromTitle("第2行第3列.png"))), { row: 1, column: 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(policy.parseSliceCoordsFromTitle("poster_r2_c1_refined.webp"))), { row: 1, column: 0 });

  const inferred = policy.inferManualComposeGrid([
    { id: "n4", title: "海报-02-02_4K.png", x: 0, y: 0, width: 2000, height: 2000 },
    { id: "n2", title: "海报-01-02-refined.png", x: 100, y: 0, width: 2000, height: 2000 },
    { id: "n3", title: "海报-02-01 (1).png", x: 200, y: 0, width: 2000, height: 2000 },
    { id: "n1", title: "海报-01-01_2x.png", x: 300, y: 0, width: 2000, height: 2000 }
  ]);

  assert.equal(inferred.strategy, "filename");
  assert.equal(inferred.matchedByFilename, true);
  assert.equal(inferred.rows, 2);
  assert.equal(inferred.cols, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(inferred.assignments)), [
    { id: "n4", row: 1, column: 1 },
    { id: "n2", row: 0, column: 1 },
    { id: "n3", row: 1, column: 0 },
    { id: "n1", row: 0, column: 0 }
  ]);
});

test("canvas fallback clusters slightly misaligned row bands and infers rectangular grids", () => {
  const policy = loadPolicy();
  const inferred = policy.inferManualComposeGrid([
    { id: "b2", title: "img-a.png", x: 310, y: 265, displayHeight: 160, width: 1000, height: 1000 },
    { id: "a2", title: "img-b.png", x: 305, y: 18, displayHeight: 160, width: 1000, height: 1000 },
    { id: "a1", title: "img-c.png", x: 20, y: 5, displayHeight: 160, width: 1000, height: 1000 },
    { id: "b1", title: "img-d.png", x: 15, y: 250, displayHeight: 160, width: 1000, height: 1000 }
  ]);

  assert.equal(inferred.strategy, "canvas");
  assert.equal(inferred.matchedByFilename, false);
  assert.equal(inferred.rows, 2);
  assert.equal(inferred.cols, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(inferred.assignments)), [
    { id: "a1", row: 0, column: 0 },
    { id: "a2", row: 0, column: 1 },
    { id: "b1", row: 1, column: 0 },
    { id: "b2", row: 1, column: 1 }
  ]);
});

test("planManualCompose fit mode auto-scales tiles >4px off without confirmation and warns on aspect distortion", () => {
  const policy = loadPolicy();
  const plan = policy.planManualCompose({
    rows: 2,
    cols: 2,
    scaleMode: "fit",
    images: [
      { id: "tl", x: 0, y: 0, width: 1000, height: 1500 },
      { id: "tr", x: 1, y: 0, width: 2016, height: 2988 },
      { id: "bl", x: 0, y: 1, width: 1992, height: 3004 },
      { id: "br", x: 1, y: 1, width: 2008, height: 2996 }
    ],
    assignments: [
      { id: "tl", row: 0, column: 0 },
      { id: "tr", row: 0, column: 1 },
      { id: "bl", row: 1, column: 0 },
      { id: "br", row: 1, column: 1 }
    ]
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.scaleMode, "fit");
  assert.equal(plan.requiresResizeConfirmation, false);
  assert.equal(plan.width, 1992 + 2016);
  assert.equal(plan.height, 2988 + 3004);
  assert.deepEqual(Array.from(plan.resizeAdjustments, (a) => a.id), ["tl", "br"]);
  assert.equal(plan.aspectWarnings.length, 0);

  const distorted = policy.planManualCompose({
    rows: 1,
    cols: 2,
    scaleMode: "fit",
    images: [
      { id: "portrait", x: 0, y: 0, width: 1000, height: 1500 },
      { id: "landscape", x: 1, y: 0, width: 1500, height: 1000 }
    ],
    assignments: [{ id: "portrait", row: 0, column: 0 }, { id: "landscape", row: 0, column: 1 }]
  });
  assert.equal(distorted.ok, true);
  assert.equal(distorted.aspectWarnings.length, 1);
  assert.equal(distorted.aspectWarnings[0].id, "landscape");
  assert.ok(distorted.aspectWarnings[0].aspectDeltaPct > 30);
});

test("softenSeamBands reduces luminance jump across vertical and horizontal seams without touching outer pixels", () => {
  const policy = loadPolicy();

  const vData = new Uint8ClampedArray(40 * 12 * 4);
  for (let y = 0; y < 12; y += 1) {
    for (let x = 0; x < 40; x += 1) {
      const i = 4 * (y * 40 + x);
      const val = x < 20 ? 100 : 160;
      vData[i] = val; vData[i + 1] = val; vData[i + 2] = val; vData[i + 3] = 255;
    }
  }
  policy.softenSeamBands({ width: 40, height: 12, data: vData }, { columnOffsets: [0, 20], rowOffsets: [0], radius: 6 });
  const leftEdge = vData[4 * (6 * 40 + 19)];
  const rightEdge = vData[4 * (6 * 40 + 20)];
  assert.ok(Math.abs(rightEdge - leftEdge) < 15, `expected softened jump < 15, got ${Math.abs(rightEdge - leftEdge)}`);
  assert.equal(vData[4 * (6 * 40 + 0)], 100, "far left pixel must remain untouched");
  assert.equal(vData[4 * (6 * 40 + 39)], 160, "far right pixel must remain untouched");

  const hData = new Uint8ClampedArray(12 * 40 * 4);
  for (let y = 0; y < 40; y += 1) {
    for (let x = 0; x < 12; x += 1) {
      const i = 4 * (y * 12 + x);
      const val = y < 20 ? 80 : 140;
      hData[i] = val; hData[i + 1] = val; hData[i + 2] = val; hData[i + 3] = 255;
    }
  }
  policy.softenSeamBands({ width: 12, height: 40, data: hData }, { columnOffsets: [0], rowOffsets: [0, 20], radius: 6 });
  const topEdge = hData[4 * (19 * 12 + 6)];
  const bottomEdge = hData[4 * (20 * 12 + 6)];
  assert.ok(Math.abs(bottomEdge - topEdge) < 15, `expected softened horizontal jump < 15, got ${Math.abs(bottomEdge - topEdge)}`);
  assert.equal(hData[4 * (0 * 12 + 6)], 80);
  assert.equal(hData[4 * (39 * 12 + 6)], 140);
});

test("planManualOverlapLayout computes overlapped grid bounds and rejects excessive overlap", () => {
  const policy = loadPolicy();
  const base = policy.planManualCompose({
    rows: 2,
    cols: 2,
    scaleMode: "fit",
    images: [
      { id: "a", x: 0, y: 0, width: 1000, height: 800 },
      { id: "b", x: 1, y: 0, width: 1000, height: 800 },
      { id: "c", x: 0, y: 1, width: 1000, height: 800 },
      { id: "d", x: 1, y: 1, width: 1000, height: 800 }
    ],
    assignments: [
      { id: "a", row: 0, column: 0 },
      { id: "b", row: 0, column: 1 },
      { id: "c", row: 1, column: 0 },
      { id: "d", row: 1, column: 1 }
    ]
  });

  const overlap = policy.planManualOverlapLayout(base, 32);
  assert.equal(overlap.ok, true);
  assert.equal(overlap.width, 1968);
  assert.equal(overlap.height, 1568);
  assert.deepEqual(JSON.parse(JSON.stringify(overlap.columnOffsets)), [0, 968]);
  assert.deepEqual(JSON.parse(JSON.stringify(overlap.rowOffsets)), [0, 768]);
  assert.equal(overlap.cells[3].leftBand, 32);
  assert.equal(overlap.cells[3].topBand, 32);
  assert.equal(overlap.cells[3].rightBand, 0);

  const threeCol = policy.planManualCompose({
    rows: 1,
    cols: 3,
    scaleMode: "fit",
    images: [
      { id: "1", x: 0, y: 0, width: 100, height: 100 },
      { id: "2", x: 1, y: 0, width: 100, height: 100 },
      { id: "3", x: 2, y: 0, width: 100, height: 100 }
    ],
    assignments: [{ id: "1", row: 0, column: 0 }, { id: "2", row: 0, column: 1 }, { id: "3", row: 0, column: 2 }]
  });
  assert.equal(policy.planManualOverlapLayout(threeCol, 50).ok, false, "interior column needs 2*overlap < width");
  assert.equal(policy.planManualOverlapLayout(threeCol, 49).ok, true);
});

test("renderManualCompose supports fit scaling, seam softening, overlap blending, suffix labels, and cached bitmaps", async () => {
  const defs = {
    a: { width: 20, height: 12, rgba: [100, 100, 100, 255] },
    b: { width: 20, height: 6, rgba: [160, 160, 160, 255] }
  };
  const sources = [
    { id: "a", src: "a", title: "海报", x: 0, y: 0, width: 20, height: 12 },
    { id: "b", src: "b", title: "海报2", x: 1, y: 0, width: 20, height: 6 }
  ];
  const assignments = [{ id: "a", row: 0, column: 0 }, { id: "b", row: 0, column: 1 }];

  // 1. Fit + soften mode (>4px height diff auto-scaled without confirm)
  const hSoften = loadEnhancedManualRenderer(defs);
  const outSoften = await hSoften.renderManualCompose(sources, 1, 2, assignments, null, {
    scaleMode: "fit",
    seamMode: "soften",
    softenRadius: 6,
    suffixLabel: "柔化6px"
  });
  assert.equal(hSoften.confirmMessages.length, 0);
  assert.equal(hSoften.canvas.width, 40);
  assert.equal(hSoften.canvas.height, 12);
  assert.equal(outSoften.file.name, "海报-手动拼接-柔化6px-stamp.png");
  const jump = Math.abs(hSoften.canvas.pixelAt(20, 6)[0] - hSoften.canvas.pixelAt(19, 6)[0]);
  assert.ok(jump < 15, `expected softened seam jump < 15, got ${jump}`);

  // 2. Fit + overlap mode with predecoded cache (must not close caller-owned bitmaps)
  const hOverlap = loadEnhancedManualRenderer(defs);
  const cachedA = { id: "a", width: 20, height: 12, rgba: [100, 100, 100, 255], closed: false, close() { this.closed = true; } };
  const cachedB = { id: "b", width: 20, height: 6, rgba: [160, 160, 160, 255], closed: false, close() { this.closed = true; } };
  const predecodedById = new Map([["a", cachedA], ["b", cachedB]]);
  const outOverlap = await hOverlap.renderManualCompose(sources, 1, 2, assignments, null, {
    scaleMode: "fit",
    seamMode: "overlap",
    overlapPx: 6,
    suffixLabel: "重叠6px",
    predecodedById
  });
  assert.equal(hOverlap.canvas.width, 34);
  assert.equal(hOverlap.canvas.height, 12);
  assert.equal(outOverlap.file.name, "海报-手动拼接-重叠6px-stamp.png");
  assert.equal(cachedA.closed, false, "caller-owned predecoded cache must not be closed");
  assert.equal(cachedB.closed, false);
  const midPixel = hOverlap.canvas.pixelAt(17, 6)[0];
  assert.ok(midPixel > 115 && midPixel < 145, `expected smooth blend near 130 in overlap band, got ${midPixel}`);
});
