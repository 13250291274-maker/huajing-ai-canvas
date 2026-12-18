"use strict";

// Offline browser regression. Use Playwright Chromium or set CHROMIUM_PATH.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "../renderer/canvas");

async function check(page) {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(4500);
  const files = [
    "assets/index-BnKmHxkv.css", "theme-v2.css", "workbench/workbench.css", "workspace-redesign.css",
    "workbench/ui/gallerySearch.mjs", "workbench/domain/assetCatalog.mjs",
    "workbench/ui/proofBook.mjs", "workbench/domain/proofBook.mjs", "workbench/services/proofBook.mjs",
    "workbench/ui/galleryLists.mjs", "workbench/domain/galleryLists.mjs",
    "workbench/ui/exportControls.mjs", "workbench/ui/galleryPanel.mjs", "workbench/ui/galleryComparison.mjs",
    "workbench/domain/brandPalette.mjs", "workbench/domain/textLayer.mjs", "workbench/domain/sizeFissionPlanner.mjs"
  ];
  await page.route("**/*", route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="UTF-8">
      ${files.filter(f => f.endsWith(".css")).map(f => '<link rel="stylesheet" href="/' + f + '">').join("")}
      <section id="jsb-workbench" data-ui-version="2"><header></header><main class="wb-content"></main></section>` });
    if (!files.includes(name)) return route.abort();
    return route.fulfill({ path: path.join(root, name), contentType: name.endsWith(".css") ? "text/css" : "text/javascript" });
  });
  await page.goto("https://gallery.invalid/");
  await page.evaluate(async () => {
    const { createGalleryPanel } = await import("/workbench/ui/galleryPanel.mjs");
    async function png(width, height, color) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, height);
      if (color === "#0066ff") ctx.clearRect(width * .6, height * .35, width * .1, height * .3);
      return new Promise(resolve => canvas.toBlob(resolve));
    }
    const images = [await png(2000, 1200, "#ff3300"), await png(2000, 1200, "#0066ff"), await png(1640, 1800, "#223344")];
    window.reads = [0, 0, 0];
    window.panel = createGalleryPanel({ document, onAction(action, { item }) {
      if (action === "load-gallery-original") {
        const index = Number(item.id);
        if (++window.reads[index] === 1 && index === 2) return new Blob(["broken"], { type: "image/png" });
        return images[index];
      }
      if (action === "load-gallery-thumbnail") return images[Number(item.id)];
    } });
    window.panel.render(document.querySelector("main"), {
      galleryResults: ["原图", "精修版", "竖版"].map((title, i) => ({
        id: String(i), type: "image", title, assetId: "asset-" + i, prompt: "检查商品边缘与透明区域"
      }))
    });
  });
  const button = name => page.locator('[data-gallery-compare="' + name + '"]');
  const boxes = page.locator("[data-gallery-select]");
  const compare = page.locator('[data-action="compare-gallery-selection"]');
  const stage = page.locator(".hj-gallery__compare-stage");
  const handle = page.getByRole("slider");
  const move = async (x, y, dx, dy) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
  };
  await page.locator(".hj-gallery__card").nth(0).hover();
  await boxes.nth(0).check();
  await page.locator(".hj-gallery__card").nth(1).hover();
  await boxes.nth(1).check();
  await compare.click();
  await page.waitForSelector('[data-gallery-compare="wipe"]:enabled');
  await page.keyboard.press("ArrowRight");
  assert.equal(await stage.getAttribute("data-mode"), "side");
  await button("wipe").click();
  await page.keyboard.press("Shift+ArrowLeft");
  assert.equal(await handle.getAttribute("aria-valuenow"), "40");
  const rect = await stage.boundingBox();
  await move(rect.x + rect.width * .4, rect.y + 80, rect.width * .35, 0);
  assert.ok(Math.abs(Number(await handle.getAttribute("aria-valuenow")) - 75) < .5);
  await handle.dblclick();
  assert.equal(await handle.getAttribute("aria-valuenow"), "50");
  await page.locator('[data-gallery-backdrop="light"]').click();

  // Sample actual composited pixels, including a transparent hole on the right.
  const sample = async () => page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const img = document.querySelector("[data-gallery-original]").getBoundingClientRect();
    const view = document.querySelector(".hj-gallery__compare-stage").getBoundingClientRect();
    return [.3, .65, .8].map(f => Array.from(ctx.getImageData(img.left - view.left + img.width * f, canvas.height / 2, 1, 1).data.slice(0, 3)));
  }, (await stage.screenshot()).toString("base64"));
  assert.deepEqual(await sample(), [[255, 51, 0], [243, 244, 246], [0, 102, 255]]);
  await button("swap").click();
  assert.deepEqual(await sample(), [[0, 102, 255], [255, 51, 0], [255, 51, 0]]);
  await page.locator("[data-gallery-actual]").click();
  const center = await page.locator("[data-gallery-viewer-scroll]").first().evaluate(s => [s.scrollLeft, s.scrollTop]);
  assert.ok(center.every(n => n > 0));
  await move(rect.x + 310, rect.y + 200, -150, -90);
  await page.waitForFunction(([x, y]) => [...document.querySelectorAll("[data-gallery-viewer-scroll]")]
    .every(s => s.scrollLeft === x + 150 && s.scrollTop === y + 90), center);
  await button("swap").click();
  await button("swap").click();
  assert.deepEqual(await page.locator("[data-gallery-viewer-scroll]").first().evaluate(s => [s.scrollLeft, s.scrollTop]),
    [center[0] + 150, center[1] + 90], "swapping preserves the inspection point");
  await button("side").click();
  await button("link").click();
  await move(rect.x + 310, rect.y + 200, -60, -30);
  const offsets = () => page.locator("[data-gallery-viewer-scroll]").evaluateAll(nodes => nodes.map(s => s.scrollLeft));
  assert.notEqual(...await offsets());
  await button("link").click();
  assert.equal(...await offsets());
  assert.deepEqual(await page.evaluate(() => window.reads), [1, 1, 0]);
  await button("pick-B").click();
  assert.equal(await boxes.nth(0).isChecked(), false);
  assert.equal(await boxes.nth(1).isChecked(), true);
  await page.locator(".hj-gallery__card").nth(2).hover();
  await boxes.nth(2).check();
  await compare.click();
  await page.locator("[data-gallery-retry]:visible").waitFor();
  assert.equal(await button("wipe").isDisabled(), true);
  await page.locator("[data-gallery-actual]").click();
  await page.locator("[data-gallery-retry]:visible").click();
  await button("wipe").click();
  await page.locator("[data-gallery-actual]").click();
  await page.setViewportSize({ width: 640, height: 720 });
  const sizes = await page.locator("[data-gallery-viewer-scroll]").evaluateAll(nodes => nodes.map(s => [s.scrollWidth, s.scrollHeight]));
  assert.deepEqual(sizes, [[2000, 1800], [2000, 1800]]);
  assert.equal(await page.locator("[data-gallery-viewer]").evaluate(v => v.scrollWidth <= v.clientWidth), true);
  await page.keyboard.press("Escape");
  assert.equal(await stage.count(), 0);
  assert.equal(await compare.evaluate(el => document.activeElement === el), true);
  assert.deepEqual(await page.evaluate(() => window.reads), [1, 2, 2]);
  await page.evaluate(() => window.panel.dispose());
  assert.deepEqual(errors, []);
  console.log("Gallery comparison passed: clipping, alpha, keys, pointer, linked pan, swap, selection, retry, mixed sizes and narrow layout.");
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try { await check(await browser.newPage({ viewport: { width: 1366, height: 850 } })); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
