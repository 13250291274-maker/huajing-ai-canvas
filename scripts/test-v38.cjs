"use strict";
// End-to-end Chromium regression test for 3.8.0 features:
// 1. Gallery local lists: save, update with confirmation, rename, export JSON, import JSON (with auto-rename).
// 2. Gallery review mode: move to bottom, batch sort (name/newest/oldest/reverse), drag-and-drop card reorder.
// 3. Proof book: copy client share message, auto-fill proof code, duplicate pick count notice, save client picks.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../renderer/canvas");

async function testGalleryV38(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 880 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e.message); });

  const files = [
    "assets/index-BnKmHxkv.css", "theme-v2.css", "workbench/workbench.css", "workspace-redesign.css",
    "workbench/ui/gallerySearch.mjs", "workbench/domain/assetCatalog.mjs",
    "workbench/ui/proofBook.mjs", "workbench/domain/proofBook.mjs", "workbench/services/proofBook.mjs",
    "workbench/ui/galleryLists.mjs", "workbench/domain/galleryLists.mjs",
    "workbench/ui/exportControls.mjs", "workbench/ui/galleryPanel.mjs", "workbench/ui/galleryComparison.mjs",
    "workbench/domain/brandPalette.mjs", "workbench/domain/textLayer.mjs", "workbench/domain/sizeFissionPlanner.mjs",
  ];
  await page.route("**/*", (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><meta charset="UTF-8">
          ${files.filter((f) => f.endsWith(".css")).map((f) => '<link rel="stylesheet" href="/' + f + '">').join("")}
          <section id="jsb-workbench" data-ui-version="2"><header></header><main class="wb-content"></main></section>`,
      });
    }
    if (!files.includes(name)) return route.abort();
    return route.fulfill({ path: path.join(root, name), contentType: name.endsWith(".css") ? "text/css" : "text/javascript" });
  });

  await page.goto("https://gallery.invalid/");
  await page.evaluate(async () => {
    window.__copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async writeText(text) { window.__copied = text; },
      },
    });
    const { createGalleryPanel } = await import("/workbench/ui/galleryPanel.mjs");
    async function png(color) {
      const c = document.createElement("canvas");
      c.width = 400; c.height = 300;
      const ctx = c.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, c.width, c.height);
      return new Promise((resolve) => c.toBlob(resolve));
    }
    const blobs = [await png("#c0392b"), await png("#2980b9"), await png("#27ae60")];
    const items = [
      { id: "0", resultId: "res-0", projectId: "p1", origin: "project-result", type: "image", title: "主图 10", assetId: "asset-0", date: "2026-03-02T10:00:00Z" },
      { id: "1", resultId: "res-1", projectId: "p1", origin: "project-result", type: "image", title: "主图 2", assetId: "asset-1", date: "2026-03-06T10:00:00Z" },
      { id: "2", resultId: "res-2", projectId: "p1", origin: "project-result", type: "image", title: "主图 1", assetId: "asset-2", date: "2026-03-01T10:00:00Z" },
    ];
    window.panel = createGalleryPanel({
      document,
      onAction(action, payload) {
        if (action === "load-gallery-original" || action === "load-gallery-thumbnail") {
          return blobs[Number(payload.item.id)];
        }
        if (action === "resolve-gallery-list") {
          const resolved = (payload.refs || []).map((ref) => items.find((i) => i.resultId === ref.resultId)).filter(Boolean);
          return { items: resolved, skipped: 0 };
        }
        return { status: "ok" };
      },
    });
    window.panel.render(document.querySelector("main"), {
      currentProjectId: "p1",
      galleryProjectId: "p1",
      galleryQuery: {},
      galleryResults: items,
      galleryResultPage: { total: items.length, offset: 0, limit: 24 },
      galleryFavoritePage: { total: 0, offset: 0, limit: 24 },
    });
  });

  // 1. Select all 3 items, open review mode, test batch sort & bottom & drag-drop
  await page.locator('[data-action="select-gallery-page"]').click();
  await page.locator('[data-action="review-gallery-selection"]').click();

  const cardTitles = () => page.locator(".hj-gallery__title").allTextContents();
  assert.deepEqual(await cardTitles(), ["主图 10", "主图 2", "主图 1"]);

  // Move first to bottom
  await page.locator('[data-gallery-position="1"] [data-gallery-order="last"]').click();
  assert.deepEqual(await cardTitles(), ["主图 2", "主图 1", "主图 10"]);

  // Batch sort: by name (natural order)
  await page.locator('[data-review-sort="name"]').click();
  assert.deepEqual(await cardTitles(), ["主图 1", "主图 2", "主图 10"]);

  // Batch sort: newest
  await page.locator('[data-review-sort="newest"]').click();
  assert.deepEqual(await cardTitles(), ["主图 2", "主图 10", "主图 1"]);

  // Batch sort: reverse
  await page.locator('[data-review-sort="reverse"]').click();
  assert.deepEqual(await cardTitles(), ["主图 1", "主图 10", "主图 2"]);

  // Drag card 0 onto card 2
  await page.locator('.hj-gallery__card[data-review-index="0"]').dragTo(
    page.locator('.hj-gallery__card[data-review-index="2"]')
  );
  assert.deepEqual(await cardTitles(), ["主图 10", "主图 2", "主图 1"]);

  // 2. Local list lifecycle: save, update with confirmation, rename, export, import (auto-rename)
  await page.locator('[data-action="toggle-gallery-list"]').click();
  const nameInput = page.locator('#hj-gallery-lists input[aria-label="新清单名称"]');
  await nameInput.fill("主图初选");
  await page.locator('[data-action="save-gallery-list"]').click();
  assert.match(await page.locator('#hj-gallery-lists [role="status"]').textContent(), /已保存「主图初选」，共 3 项/);

  // Remove 1 item from review selection, then update existing list
  await page.locator('[data-gallery-position="3"] [data-gallery-order="remove"]').click();
  await page.locator('[data-action="update-gallery-list"]').click();
  assert.match(await page.locator('#hj-gallery-lists [role="status"]').textContent(), /用当前 2 项覆盖「主图初选」/);
  await page.locator('[data-action="confirm-gallery-list"]').click();
  assert.match(await page.locator('#hj-gallery-lists [role="status"]').textContent(), /已用当前 2 项更新「主图初选」/);

  // Rename list
  await nameInput.fill("主图精修");
  await page.locator('[data-action="rename-gallery-list"]').click();
  assert.match(await page.locator('#hj-gallery-lists [role="status"]').textContent(), /重命名为「主图精修」/);

  // Export JSON and re-import same JSON -> auto-renamed copy
  const downloadPromise = page.waitForEvent("download");
  await page.locator('[data-action="export-gallery-list"]').click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /\.huajing-list\.json$/);
  const downloadedPath = await download.path();
  assert.ok(downloadedPath);

  const [fileChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator('[data-action="import-gallery-list"]').click(),
  ]);
  await fileChooser.setFiles(downloadedPath);
  await page.waitForFunction(() =>
    document.querySelector('#hj-gallery-lists [role="status"]')?.textContent?.includes("已导入「主图精修 (导入)」")
  );

  // 3. Proof book: copy client message, auto-fill proof code, duplicate pick hint, save client picks
  await page.locator('[data-action="proof-gallery-list"]').click();
  await page.locator(".hj-proof").waitFor();
  await page.locator('[data-proof="title"]').fill("3.8 客户选片");
  await page.locator('[data-proof="copy-summary"]').click();
  const copied = await page.evaluate(() => window.__copied);
  assert.match(copied, /【3\.8 客户选片】/);
  assert.match(copied, /选片册号：[0-9A-F]{10}/);

  await page.locator('[data-proof="feedback"]').click();
  await page.locator('[data-proof="fill-code"]').click();
  const filledCode = await page.locator('[data-proof="code"]').inputValue();
  assert.match(filledCode, /^[0-9A-F]{10}$/);

  await page.locator('[data-proof="picks"]').fill("2、1、2");
  assert.match(await page.locator(".hj-proof").textContent(), /已选 2 张（已自动去重 1 项） · 2、1/);

  await page.locator('[data-proof="apply"]').click();
  await page.locator(".hj-proof").waitFor({ state: "detached" });
  assert.match(await page.locator('#hj-gallery-lists [role="status"]').textContent(), /已另存.*共 2 张/);

  assert.deepEqual(errors, []);
  await page.close();
  console.log("Gallery 3.8.0 passed: local list update/rename/export/import, review sort/drag-drop, and proof book helpers.");
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    await testGalleryV38(browser);
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
