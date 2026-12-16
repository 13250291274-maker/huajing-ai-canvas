'use strict';
// Windows-only smoke test. Builds in a temporary directory, with no registry writes.
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBridge, frame } = require('../src/platform/gemini-pipe');

async function main() {
  if (process.platform !== 'win32') throw new Error('请在 Windows 上运行本机宿主自检');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'huajing-host-test-'));
  const home = path.join(base, 'HuajingGemini');
  const exe = path.join(home, 'Host.exe');
  const source = path.resolve(__dirname, '../integrations/gemini-browser/Host.cs');
  const origin = 'chrome-extension://' + 'a'.repeat(32) + '/';
  const previous = process.env.LOCALAPPDATA;
  const bridge = createBridge(async () => ({ accepted: true }));
  let child;
  try {
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, 'origins.txt'), origin + '\r\n');
    fs.writeFileSync(path.join(home, 'pair.key'), randomBytes(32));
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; Add-Type -Path $env:HJ_SOURCE -OutputType ConsoleApplication -OutputAssembly $env:HJ_EXE"],
      { env: { ...process.env, HJ_SOURCE: source, HJ_EXE: exe }, timeout: 60000 });
    process.env.LOCALAPPDATA = base;
    await bridge.start();
    child = spawn(exe, [origin, '--parent-window=0'], { windowsHide: true, timeout: 15000 });
    const chunks = [];
    child.stdout.on('data', data => chunks.push(data));
    const closed = once(child, 'close');
    const packet = frame({ owner: 'f'.repeat(48), op: 'list' });
    child.stdin.end(Buffer.concat([packet, packet]));
    const [code] = await closed;
    assert.equal(code, 0, 'Native host exited before the handshake completed');
    const ack = frame({ ok: true, jobs: [] });
    assert.deepEqual(Buffer.concat(chunks), Buffer.concat([ack, ack]));
    console.log('PASS · host compilation, authenticated pipe and two native message frames');
  } finally {
    if (child && child.exitCode === null) child.kill();
    await bridge.close();
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
