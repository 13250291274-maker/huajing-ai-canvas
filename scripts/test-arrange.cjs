"use strict";
// Use the packaged React Flow renderer and its real IndexedDB repository offline.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "../renderer/canvas");

async function check(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 880 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
  const files = [...fs.readFileSync(path.join(root, "index.html"),"utf8").matchAll(/<script src="\.\/([^"]+)"/g)]
    .map(m => m[1]).filter(n => /Policy\.js$|^(coreWriteGate|policyUtils|nodeArrangeCanvas|canvasV3|mediaPipeline|toast)\.js$/.test(n));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "board.test") return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <link rel="stylesheet" href="/assets/index-BnKmHxkv.css"><link rel="stylesheet" href="/theme-v2.css">
      <link rel="stylesheet" href="/nodeArrangeCanvas.css"><body><div id="root"></div>
      ${files.map(n => '<script src="/'+n+'"></script>').join("")}
      <script type="module">await __jsbCoreWriteGate.ready; await import("/assets/index-DW_kZ87Q.js");</script></body></html>` });
    const file = path.resolve(root, "." + url.pathname);
    if (!file.startsWith(root + path.sep) || !/\.(css|js)$/.test(file)) return route.abort();
    return route.fulfill({ path: file, contentType: file.endsWith(".css") ? "text/css" : "text/javascript" });
  });
  await page.goto("https://board.test/");
  const ready = () => page.waitForFunction(() => window.__jsbCanvasArrangeBridge?.getSnapshot().projectId);
  await ready();
  async function seed(nodes) {
    await page.evaluate(async nodes => {
      const project = await __jsbCanvasWorkbenchBridge.queryProject();
      project.graph = { nodes, edges: [] };
      const db = await new Promise(resolve => { const req = indexedDB.open("gpt-node-canvas"); req.onsuccess = () => resolve(req.result); });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("projects","readwrite");
        tx.objectStore("projects").put(project);
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    }, nodes);
    await page.reload();
    await ready();
  }
  const item = (id, x, y) => ({ id, kind: "text", text: "内容 " + id, position: { x, y }, width: 260, height: 116 });
  const sample = [item("a", 0, 0), item("b", 390, 195), item("c", 680, 360)];
  await seed(sample);
  const node = id => page.locator('.react-flow__node[data-id="' + id + '"]');
  const snapshot = () => page.evaluate(() => __jsbCanvasArrangeBridge.getSnapshot());
  await node("a").waitFor();
  const control = name => page.locator('[data-arrange="' + name + '"]');
  const dialog = page.locator(".hj-grid-dialog");
  const field = name => dialog.locator('[name="' + name + '"]');
  const pos = async () => (await snapshot()).nodes.map(n => n.position);
  const waitForPosition = (id, x, y) => page.waitForFunction(([id,x,y]) => {
    const p = __jsbCanvasArrangeBridge.getSnapshot().nodes.find(n => n.id === id)?.position;
    return p?.x === x && p?.y === y;
  }, [id,x,y]);
  async function select(ids) {
    const getPoint = async id => {
      const r = await node(id).locator(".text-node__label").boundingBox();
      return [r.x + r.width / 2, r.y + Math.max(1, r.height * .13)];
    };
    await page.mouse.click(...await getPoint(ids[0]));
    await page.keyboard.down("Shift");
    for (const id of ids.slice(1)) await page.mouse.click(...await getPoint(id));
    await page.keyboard.up("Shift");
    await page.waitForFunction(count => __jsbCanvasArrangeBridge.getSnapshot().selectedNodeIds.length === count, ids.length);
  }
  const menu = () => page.locator(".react-flow").click({ button: "right", position: { x: 129, y: 76 } });
  await select(["a", "b", "c"]);
  await menu();
  await control("grid").click();
  await field("columns").fill("2");
  await field("gap").fill("16");
  await field("order").selectOption("addition");
  assert.deepEqual(await pos(), sample.map(n => n.position));
  await field("gap").fill("-1");
  assert.ok(await field("apply").isDisabled());
  await field("gap").fill("16");
  await field("apply").click();
  await waitForPosition("c", 0, 132);
  assert.deepEqual(await pos(), [{x:0,y:0},{x:276,y:0},{x:0,y:132}]);
  await menu();
  await control("undo").click();
  await waitForPosition("c", 680, 360);
  assert.deepEqual(await pos(), sample.map(n => n.position));
  await page.locator(".jsb-node-arrange-menu").waitFor({state:"detached"});
  await page.keyboard.press("Control+Shift+l");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"detached"});
  assert.deepEqual(await pos(), sample.map(n => n.position));
  await menu();
  await control("snap").click();
  const drag = async (id, dx, dy) => {
    const r = await node(id).locator(".text-node__label").boundingBox();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+5, y);
    await page.mouse.move(x+5+dx,y+dy,{ steps: 8 });
  };
  await page.locator(".react-flow").click({position:{x:131,y:80}});
  await drag("a", 386, 40);
  await page.locator(".hj-snap-guides i:first-child").waitFor();
  await page.mouse.up();
  await waitForPosition("a",390,40);
  assert.equal(await page.locator(".hj-snap-guides").count(),0);
  // A modifier can bypass snapping without changing the saved preference.
  await page.keyboard.down("Control");
  await drag("a", 4, 14);
  await page.mouse.up();
  await page.keyboard.up("Control");
  await waitForPosition("a",394,54);
  await page.waitForFunction(async () => {
    const project = await __jsbCanvasWorkbenchBridge.queryProject(__jsbCanvasArrangeBridge.getSnapshot().projectId);
    return project.graph.nodes[0].position.x === 394;
  });
  await page.reload();
  await ready();
  await node("a").waitFor();
  await waitForPosition("a",394,54);
  assert.equal(await page.evaluate(() => localStorage.getItem("huajing.canvas.snap.v1")), "1");
  await select(["a","b"]);
  await drag("a", 21, 30);
  await page.locator(".hj-snap-guides i:first-child").waitFor();
  await page.mouse.up();
  await waitForPosition("a",420,84);
  await waitForPosition("b",416,225);
  assert.deepEqual((await pos())[2], sample[2].position);
  await page.locator(".react-flow").click({position:{x:131,y:80}});
  await page.keyboard.down("Alt");
  await drag("c", -120, -65);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.waitForFunction(() => __jsbCanvasArrangeBridge.getSnapshot().nodes.length === 4);
  assert.deepEqual((await pos())[2], sample[2].position);
  await node("a").locator("textarea").focus();
  await page.keyboard.press("Control+Shift+Period");
  assert.equal(await page.evaluate(() => localStorage.getItem("huajing.canvas.snap.v1")), "1");
  await page.locator(".react-flow").click({position:{x:130,y:79}});
  await page.keyboard.press("Control+Shift+Period");
  assert.equal(await page.evaluate(() => localStorage.getItem("huajing.canvas.snap.v1")), "0");
  await seed([item("a",0,0),item("b",500,260), ...Array.from({length:120}, (_,i) =>
    item("far-"+i, i%2 ? -9000 : 9000, 120*(i%12)))]);
  await node("a").waitFor();
  assert.ok(await page.locator(".react-flow__node").count() < 122);
  await select(["a","b"]);
  await menu();
  await control("grid").click();
  await field("columns").fill("2");
  await field("gap").fill("0");
  await field("apply").click();
  await waitForPosition("b",260,0);
  assert.deepEqual((await pos())[2], { x: 9000, y: 0 });
  await dialog.waitFor({ state: "detached" });
  await menu();
  await page.locator(".jsb-node-arrange-menu__trigger").filter({ hasText: "对齐" }).hover();
  await control("center-x").click();
  await waitForPosition("b",130,0);
  await page.locator(".jsb-node-arrange-menu").waitFor({state:"detached"});
  await menu();
  await control("grid").click();
  await page.evaluate(() => __jsbCanvasArrangeBridge.moveNodes([{id:"a",x:81,y:90}]));
  await waitForPosition("a",81,90);
  await field("apply").click();
  await dialog.getByText(/选择已变化/).waitFor();
  await field("cancel").click();
  await waitForPosition("a",81,90);
  await menu();
  assert.equal(await control("undo").count(), 0);
  await page.keyboard.press("Escape");
  console.log("Canvas passed: grid preview, undo, shortcuts, snap, bypass, group drag, Alt copy, reload and 122-node virtual board.");
  // Real decoded blob URLs under a zoomed-out viewport. Pause both workers
  // while the whole viewport moves away, then exercise the cache at capacity.
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 80;
    canvas.getContext("2d").fillRect(0,0,800,80);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const host = document.createElement("div");
    host.className = "media-node__preview";
    host.style.cssText = "display:grid;grid-template-columns:repeat(10,80px);position:fixed;inset:0 auto auto 0;width:820px;height:500px;z-index:5000";
    document.body.append(host);
    const stats = window.thumbStats = { calls: 0, active: 0, peak: 0 };
    const gate = new Promise(resolve => { window.resumeThumb = resolve; });
    const decode = window.createImageBitmap.bind(window);
    window.createImageBitmap = async (...args) => {
      stats.calls++;
      stats.peak = Math.max(stats.peak, ++stats.active);
      try { await gate; return await decode(...args); }
      finally { stats.active--; }
    };
    const images = window.testImages = [];
    for (let i = 0; i < 101; i++) {
      const img = document.createElement("img");
      img.style.cssText = "width:72px;height:20px;max-width:none;position:static";
      img.src = i === 100 ? images[0].src : URL.createObjectURL(blob);
      images.push(img);
      host.append(img);
    }
    await Promise.all(images.map(img => img.decode()));
  });
  await page.waitForFunction(() => thumbStats.calls === 2);
  await page.evaluate(() => { testImages[0].parentElement.style.top = "2000px"; });
  // Wait past the 160 ms viewport debounce before releasing in-flight decodes.
  await page.waitForFunction(() => testImages[0].getBoundingClientRect().y >= 2000);
  await page.waitForTimeout(350);
  await page.evaluate(() => resumeThumb());
  await page.waitForFunction(() => !thumbStats.active);
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => thumbStats.calls), 2);
  await page.evaluate(() => { testImages[0].parentElement.style.top = "0"; });
  await page.waitForFunction(() => testImages.filter(img => img.srcset).length >= 96, undefined, { timeout: 12000 });
  const stats = await page.evaluate(() => ({
    ...thumbStats,
    unique: new Set(testImages.map(img => img.srcset).filter(Boolean)).size,
    shared: testImages[0].srcset === testImages[100].srcset,
    original: testImages[0].getAttribute("src")
  }));
  assert.equal(stats.peak, 2);
  assert.equal(stats.unique, 96);
  assert.equal(stats.shared, true);
  assert.equal(stats.calls, 98);
  await page.evaluate(() => { testImages[0].style.width = "700px"; __hjCanvasV3.schedule(); });
  await page.waitForFunction(() => !testImages[0].srcset && testImages[0].naturalWidth === 800);
  assert.equal(await page.evaluate(() => testImages[0].src), stats.original);
  console.log("Thumbnails passed: queued work cancelled, 2 decoders, 96 cached previews, source restored on zoom.");
  assert.deepEqual(errors, []);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try { await check(browser); } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
