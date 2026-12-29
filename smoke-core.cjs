'use strict';
/**
 * 核心功能冒烟（走 Chrome DevTools Protocol）：
 * 拉起应用后连到画布页面，验证桌面桥接已注入、React 画布已挂载、后台运行时可用。
 * 只读检查，不改动任何业务数据。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { cleanupSmoke } = require('./smoke-core-shutdown.cjs');

const ROOT = __dirname;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readDevToolsPort(userData) {
  try {
    const value = fs.readFileSync(path.join(userData, 'DevToolsActivePort'), 'utf8').split(/\r?\n/, 1)[0];
    const port = Number(value);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

function parseDevToolsPortFromLog(text) {
  const match = String(text || '').match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
  if (!match) return null;
  const port = Number(match[1]);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

async function listTargets(userData, isChildUnavailable, { appPath = null, getLog = null } = {}) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    if (isChildUnavailable?.()) return null;
    try {
      const port = readDevToolsPort(userData)
        || (appPath ? readDevToolsPort(path.join(appPath, 'data', 'profile')) : null)
        || (typeof getLog === 'function' ? parseDevToolsPortFromLog(getLog()) : null);
      if (port) {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        const targets = await response.json();
        const canvas = targets.find((target) => String(target.url || '').startsWith('jsb://canvas/index.html'));
        if (canvas) return targets;
      }
    } catch {
      /* 调试端口文件或服务还没就绪 */
    }
    await sleep(1000);
  }
  return null;
}

async function evaluate(wsUrl, expression, sockets) {
  const socket = new WebSocket(wsUrl);
  sockets?.add(socket);
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    return await new Promise((resolve, reject) => {
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data));
        if (message.id === 1) {
          if (message.error) reject(new Error(JSON.stringify(message.error)));
          else resolve(message.result?.result?.value);
        }
      }, { once: true });
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
  } finally {
    sockets?.delete(socket);
    try {
      socket.close();
    } catch {
      /* 清理阶段会继续关闭其它连接 */
    }
  }
}

/** 轮询等待页面就绪：标题非空 + DOM 解析完成 + 桥接已安装。 */
async function waitForReady(wsUrl, label, sockets, isChildUnavailable) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (isChildUnavailable?.()) return null;
    try {
      const raw = await evaluate(wsUrl, `JSON.stringify({
        state: document.readyState,
        title: document.title,
        runtime: globalThis.chrome?.runtime?.id || null,
        app: Boolean(document.querySelector(".canvas-app .app-topbar")),
        project: Boolean(document.querySelector(".project-picker select option"))
      })`, sockets);
      const value = JSON.parse(raw);
      // 画布要先建 IndexedDB 里的默认项目再渲染，因此等到工作台与项目选择器都出现为止。
      if (value.state !== 'loading' && value.title && value.runtime && value.app && value.project) {
        console.log(`--- ${label} 就绪（第 ${attempt + 1} 次探测）`);
        return value;
      }
    } catch {
      /* 页面还在初始化 */
    }
    await sleep(1000);
  }
  console.log(`--- ${label} 等待就绪超时`);
  return null;
}

async function runSmoke(appPath = process.argv[2] || ROOT) {
  // 默认跑源码目录；传入 app 路径时可验证打包产物（asar）。
  const isPackaged = appPath !== ROOT;
  const electronPath = isPackaged
    ? path.join(appPath, '画境 AI 画布.exe')
    : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-core-'));
  const isolatedTemp = path.join(userData, 'temp');
  const sockets = new Set();
  const env = { ...process.env, TEMP: isolatedTemp, TMP: isolatedTemp };
  delete env.ELECTRON_RUN_AS_NODE;

  let child = null;
  let childError = null;
  let childExit = null;
  let log = '';
  let exitCode = 1;

  try {
    fs.mkdirSync(isolatedTemp, { recursive: true });
    child = spawn(electronPath, [
      ...(isPackaged ? [] : [ROOT]),
      `--user-data-dir=${userData}`,
      '--remote-debugging-port=0',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-gpu-sandbox',
      '--disable-gpu-compositing',
      '--use-gl=disabled',
      '--in-process-gpu'
    ], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.once('error', (error) => { childError = error; });
    child.once('exit', (code, signal) => { childExit = { code, signal }; });
    child.stdout?.on('data', (chunk) => { log += String(chunk); });
    child.stderr?.on('data', (chunk) => { log += String(chunk); });

    const targets = await listTargets(userData, () => childError || childExit, {
      appPath: isPackaged ? appPath : null,
      getLog: () => log
    });
    if (!targets) {
      console.log('SMOKE FAIL: 没能连上调试端口或找不到画布页面');
      if (childError) console.log(`SMOKE ERROR: ${childError.message}`);
      else if (childExit) console.log(`SMOKE ERROR: Electron 提前退出（code=${childExit.code}, signal=${childExit.signal}）`);
      console.log(log.slice(0, 2000));
    } else {
      const canvas = targets.find((target) => String(target.url || '').startsWith('jsb://canvas/index.html'));
      const background = targets.find((target) => String(target.url || '').includes('desktop-background.html'));

      const checks = [];
      checks.push(['画布页面已加载', Boolean(canvas)]);
      checks.push(['后台页面已加载', Boolean(background)]);

      await waitForReady(
        canvas.webSocketDebuggerUrl,
        'jsb://canvas/index.html',
        sockets,
        () => childError || childExit
      );

      const probe = await evaluate(canvas.webSocketDebuggerUrl, `JSON.stringify({
        title: document.title,
        bridge: typeof window.jsbDesktop,
        runtimeId: globalThis.chrome?.runtime?.id || null,
        storageReady: typeof globalThis.chrome?.storage?.local?.get === "function",
        rootMounted: (document.getElementById("root")?.childElementCount || 0) > 0,
        fallbackRemoved: !document.querySelector(".entry-fallback"),
        policyUtils: typeof globalThis.__jsbPolicyUtils?.isTaskKey === "function",
        etaReady: typeof globalThis.__jsbEta?.formatEta === "function",
        taskCards: document.querySelectorAll(".task-card").length,
        nodes: document.querySelectorAll(".react-flow__node").length,
        // 全新 userData 下画布本来就是空的，因此用「工作台已挂载」而不是「存在任务卡」做判据。
        workbenchMounted: Boolean(document.querySelector(".canvas-app .app-topbar")),
        projectReady: Boolean(document.querySelector(".project-picker select option")),
        canvasEmpty: document.querySelectorAll(".react-flow__node").length === 0
      })`, sockets);
      const parsed = JSON.parse(probe);

      checks.push(['窗口标题正确', parsed.title === '画境 AI 画布']);
      checks.push(['jsbDesktop 桥接已注入', parsed.bridge === 'object']);
      checks.push(['chrome.runtime 可用', parsed.runtimeId === 'jsb-desktop']);
      checks.push(['storage API 可用', parsed.storageReady === true]);
      checks.push(['React 画布已挂载', parsed.rootMounted === true]);
      checks.push(['首屏占位已替换', parsed.fallbackRemoved === true]);
      checks.push(['共享工具层已加载', parsed.policyUtils === true]);
      checks.push(['etaPolicy 已加载', parsed.etaReady === true]);
      checks.push(['画布工作台已挂载', parsed.workbenchMounted === true]);
      checks.push(['默认画布项目已创建', parsed.projectReady === true]);

      // 后台窗口：确认后台脚本已就绪（runtime id 由 desktop-chrome 注入）
      const bgProbe = await evaluate(background.webSocketDebuggerUrl, `JSON.stringify({
        runtimeId: globalThis.chrome?.runtime?.id || null,
        alarmsReady: typeof globalThis.chrome?.alarms?.create === "function",
        tabsReady: typeof globalThis.chrome?.tabs?.create === "function"
      })`, sockets);
      const bg = JSON.parse(bgProbe);
      checks.push(['后台 runtime 已就绪', bg.runtimeId === 'jsb-desktop']);
      checks.push(['后台 alarms API 可用', bg.alarmsReady === true]);
      checks.push(['后台 tabs API 可用', bg.tabsReady === true]);

      console.log('--- 画布页探测:', JSON.stringify(parsed));
      console.log('--- 后台页探测:', JSON.stringify(bg));
      console.log('--- 控制台错误 ---');
      const errors = log.split(/\r?\n/).filter((line) => /Uncaught|FATAL|startup failed|background failed/i.test(line));
      console.log(errors.length ? errors.slice(0, 10).join('\n') : '(none)');

      let failed = 0;
      for (const [name, ok] of checks) {
        console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}`);
        if (!ok) failed += 1;
      }
      exitCode = failed || errors.length || childError || childExit ? 1 : 0;
      console.log(exitCode ? `SMOKE FAIL (${failed} 项未通过)` : 'SMOKE OK: 全部核心检查通过');
    }
  } catch (error) {
    console.log('SMOKE ERROR', error.message);
    exitCode = 1;
  } finally {
    try {
      await cleanupSmoke({ child, childError, sockets, userData });
    } catch (error) {
      console.log('SMOKE CLEANUP ERROR', error.message);
      exitCode = 1;
    }
  }

  return exitCode;
}

if (require.main === module) {
  runSmoke().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    console.log('SMOKE ERROR', error.message);
    process.exitCode = 1;
  });
}

module.exports = { parseDevToolsPortFromLog, readDevToolsPort, runSmoke };
