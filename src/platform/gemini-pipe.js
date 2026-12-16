'use strict';

const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { GeminiTasks } = require('./gemini-tasks');

const MAX_FRAME = 900 * 1024;
function frame(value) {
  const body = Buffer.from(JSON.stringify(value));
  if (!body.length || body.length > MAX_FRAME) throw new Error('消息过大');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

// One request at a time. The nonce exchange authenticates both endpoints before JSON is read.
function accept(socket, secret, tasks) {
  let buf = Buffer.alloc(0);
  let expected;
  let authenticated = false;
  let busy = false;
  socket.setTimeout(10000, () => socket.destroy());
  socket.on('error', () => socket.destroy());
  socket.on('data', chunk => {
    if (busy || buf.length + chunk.length > MAX_FRAME + 36) return socket.destroy();
    buf = Buffer.concat([buf, chunk]);
    if (!expected) {
      if (buf.length < 32) return;
      if (buf.length !== 32) return socket.destroy();
      const nonce = randomBytes(32);
      const proof = side => createHmac('sha256', secret).update(side).update(buf).update(nonce).digest();
      expected = proof('client');
      socket.write(Buffer.concat([nonce, proof('server')]));
      buf = Buffer.alloc(0);
      return;
    }
    if (!authenticated) {
      if (buf.length < 32) return;
      if (!timingSafeEqual(buf.subarray(0, 32), expected)) return socket.destroy();
      authenticated = true;
      socket.setTimeout(95 * 60 * 1000);
      buf = buf.subarray(32);
    }
    if (buf.length < 4) return;
    const length = buf.readUInt32LE(0);
    if (!length || length > MAX_FRAME || buf.length > length + 4) return socket.destroy();
    if (buf.length < length + 4) return;
    let request;
    try { request = JSON.parse(buf.toString('utf8', 4)); } catch { return socket.destroy(); }
    buf = Buffer.alloc(0);
    busy = true;
    Promise.resolve().then(() => tasks.request(request)).then(result => frame({ ok: true, ...result }))
      .catch(error => frame({ ok: false, error: error.publicMessage || '本机通信失败，请检查画境任务' }))
      .then(bytes => {
        busy = false;
        if (!socket.destroyed) socket.write(bytes);
      }).catch(() => socket.destroy());
  });
}

function createBridge(report) {
  const tasks = new GeminiTasks(report);
  const clients = new Set();
  let server, starting, timer;
  function start() {
    if (starting) return starting;
    starting = new Promise((resolve, reject) => {
      if (process.platform !== 'win32') throw new Error('官网联动当前仅支持 Windows');
      let key;
      try { key = fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'HuajingGemini', 'pair.key')); } catch {}
      if (key?.length !== 32) throw new Error('请先加载官网联动扩展并运行 Install.ps1 注册宿主，再重启画境');
      const pipe = '\\\\.\\pipe\\huajing-gemini-' + createHmac('sha256', key).update('pipe').digest('hex');
      server = net.createServer(socket => {
        clients.add(socket);
        socket.on('close', () => clients.delete(socket));
        accept(socket, key, tasks);
      });
      server.maxConnections = 10;
      server.on('error', () => reject(new Error('官网联动无法启动，请检查是否已打开另一份画境')));
      server.listen(pipe, () => {
        timer = setInterval(() => tasks.sweep(), 30000);
        timer.unref();
        resolve();
      });
    }).catch(error => { starting = null; throw error; });
    return starting;
  }
  async function close() {
    clearInterval(timer);
    tasks.jobs.clear();
    tasks.receipts.clear();
    for (const client of clients) client.destroy();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  return { tasks, start, close };
}
module.exports = { createBridge, accept, frame, MAX_FRAME };
