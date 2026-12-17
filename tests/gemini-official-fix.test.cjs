'use strict';
// 在应用补丁后的画境源码根目录运行。只读取本地源码并模拟页面，不调用 Google。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const read = file => fs.readFileSync(path.join(process.cwd(), 'renderer/canvas', file + '.js'), 'utf8').replaceAll('\r\n', '\n');
const page = read('contentScript'), bg = read('background'), ui = read('canvasHooks'), bar = read('platformPatch');
const official = 'https://gemini.google.com/app';
const compact = value => String(value).trim().replace(/\s+/g, ' ');
function section(source, start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, '补丁位置不匹配，请先检查分支和版本 ' + start);
  return source.slice(a, b);
}
function run(body, env = {}, async = false) {
  return vm.runInNewContext('(' + (async ? 'async ' : '') + '() => {\n' + body + '\n})()', env, {timeout: 1500});
}
const routing = section(bg, '    const officialGemini = providerIdForUrl(conversationUrl)', '      const orphanImageNodes = project.graph.nodes.filter(');
function choose({ provider = 'gemini', selected = 'gemini', mode = 'text', variantMeta = null, count = 0 } = {}) {
  const settings = { 'taskAiProvider:a': selected, 'taskGeminiOutput:a': mode };
  return run(routing + 'return "blocked"; } return geminiOutput;', {
    conversationUrl: official, providerIdForUrl: () => provider, sourceTaskId: 'a',
    variantMeta, chrome: {storage: {local: {get: async () => settings}}},
    skipOrphanCheck: false, images: Array(count)
  }, true);
}
test('官网链接固定，不在地址中拼入任务信息', () => {
  const list = [];
  run(section(bar, '      if (!document.getElementById("gemini-official-web"))', '      const platformWrap ='), {
    document: { getElementById: () => null, createElement: type => ({ type, style: {} }) },
    actions: { append: item => list.push(item) }
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].href, official);
  assert.equal(list[0].target, '_blank');
  assert.equal(list[0].rel, 'noopener noreferrer');
});
test('复制去官网只复制当前任务卡提示词，用户自己发送', async () => {
  const events = {}, calls = [], prompt = '测试产品 & ?# 文本';
  const env = {
    document: { createElement: () => ({style:{}, addEventListener: (key, fn) => events[key] = fn}) },
    card: { querySelector: sel => sel === 'textarea.task-prompt' ? {value:prompt} : null },
    navigator: { clipboard: { writeText: async val => calls.push(val) } },
    window: { open: (...args) => calls.push(args[0]) }, toast: () => {}
  };
  run(section(ui, '    const transfer = document.createElement("button");\n    transfer.type = "button";\n    transfer.className = "nodrag nowheel";\n    transfer.textContent = "复制去官网', '    const showMode = () =>'), env);
  await events.click({stopPropagation(){}});
  assert.deepEqual(calls, [prompt, official]);
  env.navigator.clipboard.writeText = async () => {throw Error('denied');};
  await events.click({stopPropagation(){}});
  assert.equal(calls.length, 2);
});
test('只有显式 Gemini 对话任务放行未连线的其他图片', async () => {
  assert.equal(await choose(), 'text');
  assert.equal(await choose({selected:''}), 'blocked');
  assert.equal(await choose({provider:'chatopens'}), 'blocked');
  assert.equal(await choose({mode:'image'}), 'blocked');
  assert.equal(await choose({mode:'auto'}), 'blocked');
  assert.equal(await choose({variantMeta:{}, count:1}), 'auto');
});
const decide = section(page, '    const officialGemini = CURRENT_PROVIDER === "gemini";', '    const previousConversationTurnCount = conversationTurnCount();');
function output(provider, mode, images, wantsImage = false) {
  return run(decide + 'return [requiresImageResult, resultContext.strictImageResult].join(",");', {
    CURRENT_PROVIDER: provider, resultContext: {}, input:{prompt:'测试',images:Array(images),geminiOutput:mode},
    deliveryPolicy:{ expectsImage: (_, ref) => wantsImage || ref }
  });
}
test('对话模式允许图片输入、文字输出', () => {
  assert.equal(output('gemini','text',1), 'false,false');
  assert.equal(output('gemini','text',0,true), 'false,false');
});
test('生图模式保留严格校验，自动模式兼容旧任务', () => {
  assert.equal(output('gemini','image',0), 'true,true');
  assert.equal(output('gemini','auto',1), 'true,true');
  assert.equal(output('gemini',undefined,0), 'false,false');
});
test('镜像和其他平台不受 Gemini 设置影响', () => {
  assert.equal(output('chatopens','text',1), 'true,false');
  assert.equal(output('chatgpt','text',1), 'true,true');
});
const ready = section(page, '        if (officialGemini) {\n          const live = findComposer();', '        const currentComposer = geminiMirrorUi');
function canSend(override = {}) {
  return run('const generating = () => document.querySelector(stopSelector);\n' + ready, {
    officialGemini:true, stopSelector:'stop', findComposer:()=>({isConnected:true}),
    composerIsUploading:()=>false, hasEnabledButton:true, document:{querySelector:()=>null},
    composerText:()=> '提问',normalizeTurnText:compact,countComposerAttachments:()=>1,
    input:{prompt:'提问',images:[{}]}, ...override
  });
}
test('按钮可点且提示词与附件均匹配才发送', () => {
  assert.equal(canSend(), true);
  assert.equal(canSend({hasEnabledButton:false}), false);
  assert.equal(canSend({composerText:()=> '别的任务'}), false);
  assert.equal(canSend({composerIsUploading:()=>true}), false);
  assert.equal(canSend({countComposerAttachments:()=>0}), false);
  assert.equal(canSend({countComposerAttachments:()=>2}), false);
  assert.equal(canSend({findComposer:()=>({isConnected:false})}), false);
  assert.equal(canSend({document:{querySelector:()=>({})}}), false);
});
test('上传后使用当前输入框，并保护用户已输入的草稿', () => {
  const body = 'let composer;\n' + section(page,'    if (officialGemini) {\n      composer = findComposer();','    if ((geminiMirrorUi || chatOpensWorkUi) && !composer)') + 'return composer;';
  const current = {isConnected:true, text:''};
  const env = { officialGemini:true,findComposer:()=>current,composerText:c=>c.text,normalizeTurnText:compact,AdapterError:Error };
  assert.equal(run(body,env),current);
  current.text = '留给自己';
  assert.throws(()=>run(body,env),/manual_action_required/);
  assert.equal(current.text,'留给自己');
});
test('附件区排除常驻按钮、合并嵌套卡片', () => {
  const rule = section(page,'    if (CURRENT_PROVIDER === "gemini") {\n      // 只统计已挂载的附件','    const previews = region.querySelectorAll([');
  const child={contains:()=>false}, parent={contains:n=>n===child};
  function count(controls,cards) {
    return run(rule,{ CURRENT_PROVIDER:'gemini', isElementVisible:()=>true,
      region:{querySelectorAll:s=>s.startsWith('button')?controls:cards} });
  }
  assert.equal(count([],[]),0);
  assert.equal(count([],[parent,child]),1);
  assert.equal(count([{},{}],[parent,child]),2);
});
test('确认发送需出现本轮用户消息，不能只看输入框清空', () => {
  const body=section(page, '    if (CURRENT_PROVIDER === "gemini") {\n      // 输入框清空', '    if (chatOpensUi) {');
  const evidence=(count,match)=>run(body,{CURRENT_PROVIDER:'gemini',previousUserTurnCount:1,initialPrompt:'测试',
    userTurns:()=>Array(count),submittedTurnIsStillVisible:()=>match});
  assert.equal(evidence(1,true),false);
  assert.equal(evidence(2,false),false);
  assert.equal(evidence(2,true),true);
});
test('回执丢失时不走第二次发送通道', async () => {
  const body = 'try {\n'+section(bg,'    onSubmitAttempt?.();\n    return await tabs.sendMessage(tabId, outbound);','    if (!allowResend) throw new Error(')+'return "retry";}';
  let sent=0;
  await assert.rejects(run(body,{tabId:1,provider:'gemini',outbound:{},onSubmitAttempt:null,
    tabs:{sendMessage:async()=>{sent++;throw Error('lost');}}},true),err=>err.reason==='submission_unconfirmed');
  assert.equal(sent,1);
  assert.ok(page.includes('if (!confirmed && CURRENT_PROVIDER !== "gemini" && !chatOpensUi'));
  assert.ok(page.includes('if (!attempted && CURRENT_PROVIDER !== "gemini")'));
});
test('生成状态绑定当前 runId，拒绝接单与未知回执分开处理', async () => {
  const body = section(bg,'      if (officialGemini) {\n        if (!queue.running.includes(key)','      jsbDiagWrite("bg", "EXECUTE_IN_CHATOPENS');
  const check=receipt=>run(body,{officialGemini:true, key:'job', queue:{running:['job']},
    pendingScopes:new Map([['job',{runId:'r'}]]),runId:'r',receipt},true);
  await check({accepted:true,runId:'r'});
  await assert.rejects(check({accepted:false}),e=>e.reason==='manual_action_required');
  await assert.rejects(check({accepted:true,runId:'old'}),e=>e.reason==='submission_unconfirmed');
  await assert.rejects(check(undefined),e=>e.reason==='submission_unconfirmed');
  assert.ok(bg.includes('scope?.standardChatOpens || confirmedGemini'));
});
const main = fs.readFileSync('src/main.js','utf8').replaceAll('\r\n','\n');
const compareTest = main.includes('function openGeminiComparison()') ? test : test.skip;
function compare() {
  const source = section(main,'let geminiComparison = null;', 'function buildApplicationMenu()');
  const { EventEmitter } = require('node:events');
  const windows = [], notices = [];
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = fn => this.handler = fn;
      windows.push(this);
    }
    setMenu(menu) { this.menu = menu; }
    isDestroyed() { return false; }
    async loadURL(url) { this.url = url; }
  }
  const show = run(source + 'return openGeminiComparison;',{
    BrowserWindow: Window, AI_PROVIDER_PARTITIONS:{gemini:'persist:gemini'},
    focusWindow() {}, quitWhenNoUserWindowsRemain() {},
    dialog: {showMessageBox: async (_, args) => {notices.push(args.message);}},
    providerIdForUrl: url => url === official ? 'gemini' : undefined
  });
  show(); show();
  return {windows, notices, show};
}
compareTest('对照窗口复用分区，关闭后可以重开，不挂载预加载脚本', () => {
  const {windows,show} = compare();
  assert.equal(windows.length, 1);
  assert.equal(windows[0].url, official);
  const w = windows[0].options.webPreferences;
  assert.equal(w.partition,'persist:gemini');
  assert.equal(w.preload,undefined);
  assert.equal(w.nodeIntegration,false);
  assert.ok(w.contextIsolation && w.sandbox && w.webSecurity);
  windows[0].emit('closed'); show();
  assert.equal(windows.length,2);
});
compareTest('对照窗口限制跨站主框架跳转与弹窗', () => {
  const {windows:[win],notices} = compare();
  let blocks = 0;
  const event = {preventDefault(){blocks++;}};
  win.webContents.emit('will-navigate',event,official);
  win.webContents.emit('will-redirect',{...event,url:'https://example.org',isMainFrame:false});
  assert.equal(blocks,0);
  win.webContents.emit('will-redirect',{...event,url:'https://example.org',isMainFrame:true});
  assert.equal(blocks,1);
  assert.equal(win.handler().action,'deny');
  assert.equal(notices.length,1);
});
