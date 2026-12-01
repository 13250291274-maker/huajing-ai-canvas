const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');

/** 在临时目录里造一个独立的 DesktopStorage 实例。 */
async function makeStorage(dirName) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), dirName));
  const { DesktopStorage } = require(path.join(ROOT, 'src', 'platform', 'storage.js'));
  const storage = new DesktopStorage(path.join(dir, 'extension-storage.json'));
  await storage.ready;
  return { storage, file: path.join(dir, 'extension-storage.json'), dir };
}

test('storage：一次写入失败不会污染后续写入（写队列自愈）', async () => {
  const { storage, file } = await makeStorage('jsb-storage-');
  await storage.local.set({ a: 1 });
  assert.equal((await storage.local.get('a')).a, 1);

  // 把数据文件换成目录，模拟后续写入失败（EISDIR）
  fs.rmSync(file, { force: true });
  fs.mkdirSync(file, { recursive: true });
  await assert.rejects(() => storage.local.set({ b: 2 }));

  // 恢复后必须能继续写入 —— 旧实现会永久停留在 rejected 状态
  fs.rmSync(file, { recursive: true, force: true });
  await storage.local.set({ c: 3 });
  assert.equal((await storage.local.get('c')).c, 3);
});

test('storage：数据文件损坏时重建而不是让应用起不来', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-corrupt-'));
  const file = path.join(dir, 'extension-storage.json');
  fs.writeFileSync(file, '{ this is not json', 'utf8');
  const { DesktopStorage } = require(path.join(ROOT, 'src', 'platform', 'storage.js'));
  const storage = new DesktopStorage(file);
  // 旧实现会把 SyntaxError 直接抛给启动流程，导致应用永久无法启动
  await storage.ready;
  assert.deepEqual(await storage.local.get(null), {});
  assert.ok(fs.readdirSync(dir).some((name) => name.includes('.corrupt-')), '损坏文件应被改名留档');
});

test('alarms：损坏的闹钟文件同样自愈', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-alarm-'));
  const file = path.join(dir, 'alarms.json');
  fs.writeFileSync(file, 'not-json', 'utf8');
  const { DesktopAlarms } = require(path.join(ROOT, 'src', 'platform', 'alarms.js'));
  const alarms = new DesktopAlarms(file, () => {});
  await alarms.restore();
  assert.equal(alarms.alarms.size, 0);
});

test('主进程：IPC 解构不再因 null 抛错', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
  // 解构默认值只在 undefined 时生效，null 会抛 TypeError；必须改成 payload || {}
  assert.ok(!/ipcMain\.on\('jsb:runtime:response', \(event, \{/.test(main), 'IPC 响应不应直接解构参数');
  assert.ok(main.includes('payload || {}'), 'IPC 响应应先做空值兜底');

  const tabs = fs.readFileSync(path.join(ROOT, 'src', 'platform', 'tabs.js'), 'utf8');
  assert.ok(!/respond\(tabId, \{ requestId, response \} = \{\}\)/.test(tabs), 'tabs.respond 不应直接解构参数');
});

test('主进程：画布关闭时清理未决消息，sendToCanvas 不再静默成功', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
  assert.ok(main.includes("rejectPendingForWebContents(createdWebContents, new Error('画布已关闭'))"), '画布关闭时应使用关闭前捕获的 webContents 清理未决消息');
  assert.ok(main.includes("throw new Error('画布已关闭')"), '画布不可用时 sendToCanvas 必须抛错');
});

test('后台：派发时缺执行上下文的任务会被收尾而不是静默跳过', () => {
  const source = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'background.js'), 'utf8');
  const body = source.match(/async function startWaitingTasks\(\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.ok(body, 'background 必须定义 startWaitingTasks');
  assert.ok(/orphanKeys\.push\(\{\s*key,\s*reason:/.test(body), '必须收集缺少执行上下文任务及其恢复原因');
  assert.ok(body.includes('failStuckTask(key, reason'), '孤儿任务应按记录的原因转失败态');
  assert.ok(body.includes('activeTabWrites.run("active-tabs"'), 'activeTaskScopes 的写入必须与其他写入同一把锁');
});

test('后台：广播与结果投递都带超时保护', () => {
  const source = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'background.js'), 'utf8');
  assert.ok(source.includes('BROADCAST_TIMEOUT_MS'), 'broadcast 必须有超时上限');
  assert.ok(/resultDeliveryPolicy\.withTimeout\(\s*\(\) => chrome\.runtime\.sendMessage/.test(source), 'broadcast 应套用 withTimeout');
});

test('内容脚本：先校验对话再登记 runId，取消后不再回传结果', () => {
  const source = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'contentScript.js'), 'utf8');
  const gateIndex = source.indexOf('__jsbRunGatePolicy.accept(message.projectId');
  const matchIndex = source.indexOf('expectedChatOpensConversationMatches(location.href, message.expectedConversationUrl)');
  assert.ok(gateIndex > 0 && matchIndex > 0, '两段校验都应存在');
  assert.ok(matchIndex < gateIndex, '必须先校验对话再登记 runId');
  assert.ok(source.includes('if (state?.cancelled) return;'), '取消后不应继续回传结果');
  assert.ok(/region\.querySelectorAll\("img"\)\.length >= previousImageCount \+ images\.length/.test(source), '多图上传必须校验完整增量');
});
