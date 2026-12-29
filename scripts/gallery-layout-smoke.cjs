'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const WebSocket = require('ws');
const packageVersion = require('../package.json').version;

const root = path.resolve(__dirname, '..');
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const outputDirectory = path.resolve(process.argv[2] || path.join(root, 'artifacts', 'gallery-runtime-smoke'));

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function svg(width, height, index) {
  const hue = (index * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="hsl(${hue} 52% 34%)"/><circle cx="${width / 2}" cy="${height / 2}" r="${Math.min(width, height) / 4}" fill="#65d9c2"/><text x="5%" y="12%" fill="white" font-size="${Math.max(16, Math.min(width, height) / 12)}">${width} × ${height}</text></svg>`;
}

function makeHarness() {
  const canvasUrl = pathToFileURL(path.join(root, 'renderer', 'canvas')).href;
  const shapes = [[900, 900], [800, 1000], [1600, 900], [1800, 600], [600, 1400]];
  const items = Array.from({ length: 25 }, (_, index) => {
    const [width, height] = shapes[index % shapes.length];
    return {
      id: JSON.stringify(['smoke-project', `result-${index}`]),
      resultId: `result-${index}`,
      projectId: 'smoke-project',
      assetId: `asset-${index}`,
      title: `浏览器样图 ${index + 1}`,
      type: 'image',
      width,
      height,
      missing: false,
      parameters: { prompt: '仅用于本机页面布局检查' }
    };
  });
  const favorites = items.slice(0, 5).map((item, index) => ({
    id: `favorite-${index}`,
    assetId: item.assetId,
    name: `已收藏 ${index + 1}`,
    type: 'image',
    mimeType: 'image/svg+xml',
    width: item.width,
    height: item.height,
    sourceRefs: [{ projectId: 'smoke-project', savedAt: '2026-11-03T10:00:00.000Z' }]
  }));
  const thumbs = items.map((item, index) => [item.id, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg(item.width, item.height, index))}`]);
  const originals = items.map((item, index) => svg(item.width, item.height, index));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="${canvasUrl}/tokens.css"><link rel="stylesheet" href="${canvasUrl}/assets/index-BnKmHxkv.css"><link rel="stylesheet" href="${canvasUrl}/ui-redesign.css"><link rel="stylesheet" href="${canvasUrl}/theme-v2.css"><link rel="stylesheet" href="${canvasUrl}/workbench/workbench.css"><link rel="stylesheet" href="${canvasUrl}/workspace-redesign.css">
<style>html,body{width:100%;height:100%;margin:0;overflow:hidden}#smoke-canvas{position:absolute;inset:0}</style></head><body>
<div id="smoke-canvas" data-smoke-selection="preserved">画布状态检查标记</div><main id="smoke-host"></main>
<script type="module">
import { createWorkbenchShell } from '${pathToFileURL(path.join(root, 'renderer/canvas/workbench/ui/shell.mjs')).href}';
import { createWorkbenchRouter } from '${pathToFileURL(path.join(root, 'renderer/canvas/workbench/ui/router.mjs')).href}';
try {
  const shapes = ${JSON.stringify(shapes)};
  const items = ${JSON.stringify(items)};
  const favorites = ${JSON.stringify(favorites)};
  const thumbEntries = ${JSON.stringify(thumbs)};
  const originalImages = ${JSON.stringify(originals)};
  const stats = { actions: [], observersCreated: 0, observersDisconnected: 0, urlsCreated: 0, urlsRevoked: 0 };
  const NativeObserver = window.IntersectionObserver;
  window.IntersectionObserver = class extends NativeObserver {
    constructor(callback, options) { super(callback, options); stats.observersCreated += 1; }
    disconnect() { stats.observersDisconnected += 1; return super.disconnect(); }
  };
  const createUrl = URL.createObjectURL.bind(URL);
  const revokeUrl = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (blob) => { stats.urlsCreated += 1; return createUrl(blob); };
  URL.revokeObjectURL = (url) => { stats.urlsRevoked += 1; return revokeUrl(url); };
  const router = createWorkbenchRouter({ view: 'gallery', projectId: 'smoke-project' });
  router.navigate('gallery');
  const canvasRoot = document.getElementById('smoke-canvas');
  const shell = createWorkbenchShell({
    document, host: document.getElementById('smoke-host'), canvasRoot, router,
    uiPreferences: { version: 1, newGalleryEnabled: true, theme: 'dark', density: 'comfortable', sidebarCollapsed: false, detailsVisible: true },
    onStudioAction: async (action, payload) => {
      stats.actions.push(action);
      if (action === 'load-gallery-original') {
        const item = payload.item;
        const index = Math.max(0, items.findIndex((entry) => entry.id === item.id));
        return new Blob([originalImages[index]], { type: 'image/svg+xml' });
      }
      if (action === 'invalidate-export-plan') return { status: 'ok' };
      return { status: 'ok' };
    }
  });
  shell.setCurrentProject({ id: 'smoke-project', name: '浏览器样例画布', graph: { nodes: [], edges: [] } });
  shell.setStudioData({
    galleryResults: items,
    galleryResultPage: { items, total: items.length, offset: 0, limit: 50, nextOffset: null },
    galleryFavorites: favorites,
    galleryFavoritePage: { items: favorites, total: favorites.length, offset: 0, limit: 50, nextOffset: null },
    thumbnailUrls: new Map(thumbEntries),
    currentProjectId: 'smoke-project',
    exportPlan: null,
    exportProgress: null
  });
  shell.open();
  window.gallerySmoke = { shell, router, stats, canvasRoot, items, favorites };
  window.gallerySmokeReady = true;
} catch (error) { window.gallerySmokeError = String(error?.stack || error); }
</script></body></html>`;
}

function connectCdp(socket) {
  let nextId = 0;
  const pending = new Map();
  socket.on('message', (raw) => {
    const message = JSON.parse(String(raw));
    if (!message.id) return;
    const waiting = pending.get(message.id);
    if (!waiting) return;
    pending.delete(message.id);
    if (message.error) waiting.reject(new Error(message.error.message));
    else waiting.resolve(message.result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new Error(`CDP timeout: ${method}`));
    }, 15000).unref?.();
  });
}

async function evaluate(cdp, expression) {
  const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Browser evaluation failed');
  return result.result.value;
}

async function waitForPage(cdp) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await evaluate(cdp, '({ ready: Boolean(window.gallerySmokeReady), error: window.gallerySmokeError || null })');
    if (value.error) throw new Error(value.error);
    if (value.ready) return;
    await delay(100);
  }
  throw new Error('Gallery fixture did not initialize');
}

async function measure(cdp, width, height, scale, screenshotName) {
  await cdp('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: scale, mobile: width < 600
  });
  await evaluate(cdp, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await evaluate(cdp, 'Promise.all([...document.querySelectorAll(".hj-gallery__thumbnail")].map(image => image.decode().catch(() => {})))');
  const metrics = await evaluate(cdp, `(() => {
    const grid = document.querySelector('.hj-gallery__items');
    const card = document.querySelector('.hj-gallery__card');
    const frame = document.querySelector('.hj-gallery__image-frame');
    const image = document.querySelector('.hj-gallery__thumbnail');
    const main = document.querySelector('.wb-main');
    const layout = document.querySelector('.wb-layout');
    const style = getComputedStyle(grid);
    return {
      width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
      columns: style.gridTemplateColumns.split(' ').length,
      gridTemplateColumns: style.gridTemplateColumns,
      cardWidth: card?.getBoundingClientRect().width || 0,
      frameWidth: frame?.getBoundingClientRect().width || 0,
      frameHeight: frame?.getBoundingClientRect().height || 0,
      frameRatio: frame ? Number((frame.getBoundingClientRect().width / frame.getBoundingClientRect().height).toFixed(3)) : 0,
      imageFit: image ? getComputedStyle(image).objectFit : '',
      imageNaturalSizes: [...document.querySelectorAll('.hj-gallery__thumbnail')].slice(0,5).map(({naturalWidth,naturalHeight}) => [naturalWidth,naturalHeight]),
      viewportOverflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
      mainWidth: main?.getBoundingClientRect().width || 0,
      navHeight: document.querySelector('.wb-navigation')?.getBoundingClientRect().height || 0,
      layoutHeight: layout?.getBoundingClientRect().height || 0,
      detailsDisplay: getComputedStyle(document.querySelector('.wb-details')).display
    };
  })()`);
  if (screenshotName) {
    const image = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
    await fs.writeFile(path.join(outputDirectory, screenshotName), Buffer.from(image.data, 'base64'));
  }
  return metrics;
}

async function run() {
  await fs.mkdir(outputDirectory, { recursive: true });
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'huajing-gallery-edge-'));
  const htmlPath = path.join(temp, 'gallery.html');
  const profilePath = path.join(temp, 'profile');
  await fs.writeFile(htmlPath, makeHarness(), 'utf8');
  const browser = spawn(edgePath, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-crash-reporter', '--allow-file-access-from-files', '--remote-allow-origins=*',
    '--remote-debugging-port=0', `--user-data-dir=${profilePath}`, pathToFileURL(htmlPath).href
  ], { stdio: 'ignore', windowsHide: true });
  let socket;
  let closeBrowser;
  try {
    const portFile = path.join(profilePath, 'DevToolsActivePort');
    let port;
    for (let attempt = 0; attempt < 150; attempt += 1) {
      try {
        port = Number((await fs.readFile(portFile, 'utf8')).split(/\r?\n/)[0]);
        break;
      } catch {
        if (browser.exitCode !== null) throw new Error(`Edge exited with code ${browser.exitCode}`);
        await delay(100);
      }
    }
    if (!port) throw new Error('Edge remote debugging did not start');
    const targetResponse = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(pathToFileURL(htmlPath).href)}`, { method: 'PUT' });
    if (!targetResponse.ok) throw new Error(`Cannot open fixture in Edge: ${targetResponse.status}`);
    const target = await targetResponse.json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    const cdp = connectCdp(socket);
    closeBrowser = () => cdp('Browser.close');
    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await waitForPage(cdp);

    const sizes = [
      [1426, 953, 1, 'gallery-1426x953.png'],
      [1366, 768, 1, 'gallery-1366x768.png'],
      [1920, 1080, 1, 'gallery-1920x1080.png'],
      [390, 844, 1, 'gallery-390x844.png'],
      [1426, 953, 1.25, null],
      [1426, 953, 1.5, null]
    ];
    const layouts = [];
    for (const [width, height, scale, screenshot] of sizes) layouts.push(await measure(cdp, width, height, scale, screenshot));

    await cdp('Emulation.setDeviceMetricsOverride', { width: 1426, height: 953, deviceScaleFactor: 1, mobile: false });
    const interaction = await evaluate(cdp, `(async () => {
      const smoke = window.gallerySmoke;
      const checks = {};
      checks.galleryHeadingCount = document.querySelectorAll('#jsb-workbench .wb-view-title').length
        + document.querySelectorAll('.hj-gallery__header .hj-gallery__title').length;
      const selects = [...document.querySelectorAll('[data-gallery-select]')];
      selects[0].checked = true; selects[0].dispatchEvent(new Event('change', { bubbles: true }));
      selects[1].checked = true; selects[1].dispatchEvent(new Event('change', { bubbles: true }));
      checks.selectedCount = document.querySelector('[data-gallery-selection-count]').textContent;
      await document.querySelector('[data-action="compare-gallery-selection"]').click();
      await new Promise(resolve => setTimeout(resolve, 100));
      checks.comparisonCount = document.querySelectorAll('[data-gallery-original]').length;
      await document.querySelector('[data-gallery-actual]').click();
      checks.actualScale = document.querySelector('[data-gallery-viewer]').getAttribute('data-scale');
      checks.actualImageWidth = document.querySelector('[data-gallery-original]').getBoundingClientRect().width;
      await document.querySelector('[data-gallery-fit]').click();
      checks.fitScale = document.querySelector('[data-gallery-viewer]').getAttribute('data-scale');
      document.querySelector('[data-gallery-viewer]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 20));
      checks.escapeClosed = !document.querySelector('[data-gallery-viewer]');
      await document.querySelector('[data-gallery-filter="favorites"]').click();
      checks.favoriteFilterCount = document.querySelectorAll('[data-gallery-item]').length;
      await document.querySelector('[data-gallery-filter="results"]').click();
      checks.resultFilterCount = document.querySelectorAll('[data-gallery-item]').length;
      await document.querySelector('[data-gallery-layout="list"]').click();
      checks.listColumnCount = getComputedStyle(document.querySelector('.hj-gallery__items')).gridTemplateColumns.split(' ').length;
      await document.querySelector('[data-gallery-layout="grid"]').click();
      smoke.shell.setUiPreferences({ ...smoke.shell.getUiPreferences(), theme: 'light' });
      checks.lightTheme = getComputedStyle(document.querySelector('#jsb-workbench')).colorScheme;
      smoke.shell.setUiPreferences({ ...smoke.shell.getUiPreferences(), theme: 'dark' });
      checks.darkTheme = getComputedStyle(document.querySelector('#jsb-workbench')).colorScheme;
      const images = [...document.querySelectorAll('.hj-gallery__thumbnail')];
      for (let index = 0; index < 20; index += 1) {
        await images[0].closest('.hj-gallery__card').querySelector('[data-gallery-open]').click();
        await new Promise(resolve => setTimeout(resolve, 30));
        document.querySelector('[data-gallery-viewer]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        smoke.shell.close();
        smoke.shell.open();
      }
      smoke.shell.close();
      checks.observersCreated = smoke.stats.observersCreated;
      checks.observersDisconnected = smoke.stats.observersDisconnected;
      checks.urlsCreated = smoke.stats.urlsCreated;
      checks.urlsRevoked = smoke.stats.urlsRevoked;
      checks.canvasRestored = !smoke.canvasRoot.hidden && smoke.canvasRoot.dataset.smokeSelection === 'preserved';
      checks.generationActions = smoke.stats.actions.filter(action => /generate|submit|create-task/i.test(action));
      return checks;
    })()`);

    const failures = [];
    const primary = layouts.find(({ width, height, dpr }) => width === 1426 && height === 953 && dpr === 1);
    if (![3, 4].includes(primary.columns)) failures.push(`1426×953 has ${primary.columns} columns`);
    if (primary.cardWidth < 224 || primary.cardWidth > 300) failures.push(`1426×953 card width is ${primary.cardWidth}px`);
    if (primary.frameHeight < 120 || Math.abs(primary.frameRatio - 4 / 3) > 0.04) failures.push('Gallery image frame is too short or not 4:3');
    if (primary.imageFit !== 'contain') failures.push(`image object-fit is ${primary.imageFit}`);
    if (layouts.some(({ viewportOverflow }) => viewportOverflow > 1)) failures.push('A tested viewport has horizontal overflow');
    if (layouts.at(3).columns < 1 || layouts.at(3).cardWidth < 190) failures.push('Narrow gallery cards are too small');
    if (layouts.at(3).navHeight > 220) failures.push(`Narrow navigation occupies ${layouts.at(3).navHeight}px`);
    if (interaction.comparisonCount !== 2) failures.push(`Comparison loaded ${interaction.comparisonCount} original images`);
    if (!interaction.escapeClosed) failures.push('Escape did not close the image viewer');
    if (interaction.favoriteFilterCount !== 5 || interaction.resultFilterCount !== 25) failures.push('Gallery filters returned incorrect sample counts');
    if (interaction.listColumnCount !== 1) failures.push('List layout is not a single column');
    if (interaction.galleryHeadingCount !== 1) failures.push('The gallery shows duplicate page headings');
    if (interaction.urlsCreated !== interaction.urlsRevoked) failures.push('Viewer object URLs were not released');
    if (interaction.observersDisconnected < 20) failures.push('Gallery observers were not disconnected during 20 reopen cycles');
    if (!interaction.canvasRestored) failures.push('Canvas DOM state was not restored after closing the workbench');
    if (interaction.generationActions.length) failures.push(`Unexpected task submission action: ${interaction.generationActions.join(', ')}`);

    const report = {
      version: packageVersion,
      browser: 'Microsoft Edge headless, fresh temporary profile',
      testedAt: new Date().toISOString(),
      layouts,
      interactions: interaction,
      failures
    };
    await fs.writeFile(path.join(outputDirectory, 'gallery-layout-smoke.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (failures.length) process.exitCode = 1;
  } finally {
    try {
      await closeBrowser?.();
    } catch {
      socket?.close();
    }
    if (browser.exitCode === null) {
      await Promise.race([new Promise((resolve) => browser.once('exit', resolve)), delay(5000)]);
    }
    if (browser.exitCode === null) {
      try {
        execFileSync('taskkill.exe', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } catch {
        browser.kill();
      }
      await Promise.race([new Promise((resolve) => browser.once('exit', resolve)), delay(3000)]);
    }
    socket?.close();
    let cleanupError;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await fs.rm(temp, { recursive: true, force: true });
        cleanupError = null;
        break;
      } catch (error) {
        cleanupError = error;
        if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) break;
        await delay(150);
      }
    }
    if (cleanupError) throw cleanupError;
  }
}

run().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
