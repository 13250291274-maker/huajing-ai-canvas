'use strict';
// Optional Playwright test. All requests are fulfilled locally. No Google sign-in or native host.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { create, app, prompt, image } = require('../tests/fixtures/gemini-harness.cjs');
const root = path.resolve(__dirname, '../integrations/gemini-browser/extension');
const code = file => fs.readFileSync(path.join(root, file), 'utf8');
async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.href === app) return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
        '<style>user-query,model-response,message-content,file-chip {display:block}</style>' +
        '<main></main><input-area-v2><rich-textarea><div contenteditable="true"></div></rich-textarea></input-area-v2>' +
        '<button id="send">发送</button>' });
      const file = url.pathname.slice(1);
      if (url.host === 'panel.test' && ['panel.html','panel.css','page.js','panel.js'].includes(file)) {
        return route.fulfill({ body: code(file), contentType: file.endsWith('.html') ? 'text/html; charset=utf-8'
          : file.endsWith('css') ? 'text/css' : 'text/javascript; charset=utf-8' });
      }
      return route.abort();
    });
    const canvas = await context.newPage();
    const hooks = fs.readFileSync(path.resolve(__dirname, '../renderer/canvas/canvasHooks.js'), 'utf8');
    const codeStart = hooks.indexOf('  function previewBrowserTask(');
    const preview = hooks.slice(codeStart, hooks.indexOf('  function init() {', codeStart));
    await canvas.addScriptTag({ content: preview });
    await canvas.evaluate(({ image, prompt, app }) => {
      window.jsbDesktop = { geminiBrowser: (action, data) => { window.decision = { action, ...data }; } };
      window.toast = () => {};
      window.previewBrowserTask({ id: 'demo', prompt, images: Array(5).fill(image), mode: 'text', target: app });
    }, { image, prompt, app });
    assert.equal(await canvas.locator('dialog img').count(), 5);
    assert.equal(await canvas.locator('dialog pre').innerText(), prompt);
    assert.equal(await canvas.evaluate(() => window.decision), undefined);
    await canvas.getByText('确认准备', { exact: true }).click();
    assert.deepEqual(await canvas.evaluate(() => window.decision), { action: 'decision', id: 'demo', approved: true });
    await canvas.close();
    console.log(browser.version(), 'preview PASS');
    const page = await context.newPage();
    await page.goto(app);
    await page.addScriptTag({ content: code('page.js') });
    await page.evaluate(() => {
      const area = document.querySelector('input-area-v2'), input = document.querySelector('[contenteditable]');
      input.onpaste = e => {
        e.preventDefault();
        for (const file of e.clipboardData.files) {
          const chip = document.createElement('file-chip');
          chip.textContent = file.name;
          area.append(chip);
        }
      };
      document.querySelector('#send').onclick = () => {
        history.replaceState({}, '', '/app/one');
        const question = document.createElement('user-query');
        question.innerText = input.innerText;
        const answer = document.createElement('model-response');
        const part = document.createElement('message-content');
        part.innerText = '师徒五人误入画中，合力找回月亮。';
        answer.append(part);
        document.querySelector('main').append(question, answer);
        input.innerText = '';
        document.querySelectorAll('file-chip').forEach(el => el.remove());
      };
    });
    let env;
    const panel = await context.newPage();
    panel.setDefaultTimeout(6000);
    panel.on('dialog', dialog => dialog.accept());
    panel.on('pageerror', error => console.error(error.message));
    await panel.exposeFunction('nativeRequest', async message => {
      try { return { ok: true, ...await env.tasks.request(message) }; }
      catch (e) { return { error: e.message }; }
    });
    await panel.exposeFunction('runScript', args => page.evaluate(args => window.geminiPage(...args), args));
    await panel.addInitScript(() => {
      window.chrome = { tabs: { get: async () => ({ active: true, url: 'https://gemini.google.com/app' }) },
        storage: { session: { get: async () => ({}), set: async () => {} } },
        scripting: { executeScript: async options => [{ documentId: 'document', frameId: 0, result: await window.runScript(options.args) }] },
        runtime: { connect: () => {
          let receive;
          return { onMessage: { addListener: cb => { receive = cb; } }, onDisconnect: { addListener() {} },
            postMessage: message => window.nativeRequest(message).then(receive) };
        } } };
    });
    const waitFor = async text => {
      try { await panel.locator('#status').filter({ hasText: text }).waitFor(); }
      catch (e) { throw Error(text + ' / ' + await panel.locator('#status').innerText()); }
    };
    for (const mode of ['text', 'image']) {
      const count = mode === 'text' ? 5 : 0;
      env = await create({ mode, count, url: mode === 'image' ? app + '/one' : undefined });
      env.tasks.approve(env.id);
      await panel.goto('https://panel.test/panel.html?tab=1');
      await waitFor('请核对任务编号');
      await panel.selectOption('#jobs', env.id);
      await panel.click('#claim');
      await waitFor('确认账号');
      assert.equal(await panel.locator('#refs img').count(), count);
      if (mode === 'text') {
        await page.locator('[contenteditable]').fill('保留用户草稿');
        await panel.click('#fill');
        await waitFor('未覆盖');
        assert.equal(await page.locator('[contenteditable]').innerText(), '保留用户草稿');
        await page.locator('[contenteditable]').fill('');
      }
      await panel.click('#fill');
      await waitFor('草稿已匹配');
      assert.equal(await page.locator('[contenteditable]').innerText(), prompt);
      assert.equal(await page.locator('file-chip').count(), count);
      assert.equal(await page.locator('user-query').count(), mode === 'text' ? 0 : 1);
      await page.click('#send'); // test user action, never performed by extension
      await panel.click('#read');
      await waitFor(mode === 'text' ? '请核对回复' : '未自动抓到原图，请从本轮回复下载原图后在下方选择文件回传。');
      if (mode === 'image') {
        await panel.setInputFiles('#images', { name: 'result.png', mimeType: image.mimeType, buffer: Buffer.from(image.base64, 'base64') });
      }
      await panel.check('#confirmed');
      await panel.click('#commit');
      await waitFor('已确认保存');
      assert.equal(env.project.graph.nodes[1].kind, mode === 'text' ? 'text_result' : 'result');
      assert.equal(env.project.graph.nodes[0].conversationUrl, app + '/one');
      console.log(browser.version(), mode, 'PASS');
    }
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
