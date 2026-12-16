'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHash, createHmac, randomBytes } = require('node:crypto');
const { create, image, app, prompt } = require('./fixtures/gemini-harness.cjs');
const { CHUNK, GeminiTasks, conversation } = require('../src/platform/gemini-tasks');
const { accept, frame, MAX_FRAME } = require('../src/platform/gemini-pipe');
const owner = 'a'.repeat(48);
const first = { tab: 1, document: 'abc', account: 'f'.repeat(64), turns: 0, url: app, question: '' };
const sent = { ...first, turns: 1, url: app + '/session', question: 'e'.repeat(64) };
const sha = data => createHash('sha256').update(data).digest('hex');

async function setup(options = {}) {
  const env = await create(options);
  const { tasks, id } = env;
  assert.deepEqual((await tasks.request({ op: 'list', owner })).jobs, []);
  tasks.approve(id);
  const { runId, grant, deliveryId, ...payload } = await tasks.request({ op: 'claim', owner, id, binding: first });
  const send = (op, fields) => tasks.request({ op, owner, id, runId, grant, deliveryId, binding: sent, ...fields });
  return { ...env, env, send, payload };
}
test('Gemini browser · five references, one prompt, one text node, receipt idempotence', async () => {
  const { env, send, payload } = await setup();
  assert.equal(payload.prompt, prompt);
  assert.equal(payload.files.length, 5);
  for (let i = 0; i < 5; i++) assert.equal((await send('read', { binding: first, index: i, seq: 0 })).data, image.base64);
  await assert.rejects(send('draft', { matched: true, binding: first, count: 1 }));
  await send('draft', { matched: true, binding: first, count: 5 });
  await assert.rejects(send('begin', { files: [], text: '旧回复' }));
  await send('sent', { count: 5, confirmed: true });
  await send('begin', { files: [], text: '师徒五人误入画中，联手找回月亮。' });
  const ack = await send('commit');
  assert.equal(ack.saved, true);
  assert.deepEqual(await send('commit'), ack);
  assert.equal(env.project.graph.nodes.length, 2);
  assert.equal(env.project.graph.nodes[1].kind, 'text_result');
  assert.equal(env.project.graph.nodes[0].conversationUrl, sent.url);
  assert.equal(env.project.graph.nodes[0].status, 'completed');
  assert.equal(env.project.graph.edges.length, 1);
  assert.equal(env.context.queue.running.length, 0);
});
test('Gemini browser · missing canvas ACK only retries delivery', async () => {
  const { env, send } = await setup({ failAck: true });
  await send('sent', { count: 5, confirmed: true });
  await send('begin', { files: [], text: '一次保存' });
  await assert.rejects(send('commit'), /画布未确认/);
  await assert.rejects(send('begin', { files: [], text: '换成另一轮' }));
  await send('sent', { count: 5, confirmed: true });
  await send('begin', { files: [], text: '一次保存' });
  assert.equal((await send('commit')).saved, true);
  assert.equal(env.project.graph.nodes.length, 2);
  assert.equal(env.project.graph.nodes[0].status, 'completed');
  assert.equal(env.project.graph.nodes[0].runCount, 1);
});
test('Gemini browser · refusal is manual and cannot submit another request', async () => {
  const { env, send } = await setup();
  await send('sent', { count: 5, confirmed: true });
  await send('begin', { files: [], text: '由于程序代码的局限，我没法办到。' });
  assert.equal((await send('commit')).event, 'refused');
  assert.equal(env.project.graph.nodes.length, 1);
  assert.equal(env.project.graph.nodes[0].status, 'manual_action');
  assert.equal(env.tasks.jobs.size, 0);
});
test('Gemini browser · cancellation revokes access and ignores late result', async () => {
  const { env, send } = await setup();
  await send('cancel', { binding: first });
  await assert.rejects(send('sent', { count: 5, confirmed: true }));
  assert.equal(env.project.graph.nodes[0].status, 'manual_action');
  assert.equal(env.context.queue.running.length, 0);
});
test('Gemini browser · stale project run and forged delivery never reach the graph', async () => {
  const { env, send } = await setup();
  await assert.rejects(send('sent', { runId: 'old', count: 5, confirmed: true }));
  await assert.rejects(send('sent', { deliveryId: 'wrong', count: 5, confirmed: true }));
  await send('sent', { count: 5, confirmed: true });
  await send('begin', { files: [], text: '不应写入' });
  env.context.pendingScopes.set('p:t', { runId: 'new' });
  await assert.rejects(send('commit'));
  assert.equal(env.project.graph.nodes.length, 1);
});
test('Gemini browser · owner, document, account, conversation and turn are bound', async () => {
  const { env, send } = await setup();
  await assert.rejects(send('claim', { owner: 'c'.repeat(48), rebind: true }));
  for (const bad of [{ tab: 2 }, { document: 'changed' }, { account: 'a'.repeat(64) }, { turns: 2 }, { url: app }]) {
    await assert.rejects(send('sent', { count: 5, confirmed: true, binding: { ...sent, ...bad } }));
  }
  await send('sent', { count: 5, confirmed: true });
  await assert.rejects(send('begin', { binding: { ...sent, url: app + '/other' }, files: [], text: 'wrong' }));
  await assert.rejects(send('claim', { binding: { ...sent, question: '9'.repeat(64) }, rebind: true }));
  const resumed = await send('claim', { binding: { ...sent, document: 'refreshed' }, rebind: true });
  assert.equal(resumed.state, 'sent');
  await assert.rejects(send('status'));
  assert.equal(env.tasks.jobs.size, 1);
});
test('Gemini browser · cannot claim two tasks on one tab, expiration releases memory', async () => {
  let now = 0;
  const tasks = new GeminiTasks(() => {}, () => now);
  function add(key) {
    const id = tasks.prepare({ key, projectId: 'p', taskId: key, runId: key, prompt, images: [], mode: 'text', target: app });
    tasks.approve(id);
    return id;
  }
  const a = add('one'), b = add('two');
  await tasks.request({ op: 'claim', owner, id: a, binding: first });
  await assert.rejects(tasks.request({ op: 'claim', owner, id: b, binding: first }));
  await tasks.request({ op: 'claim', owner, id: b, binding: { ...first, tab: 2 } });
  now = 90 * 60000;
  assert.deepEqual((await tasks.request({ op: 'list', owner })).jobs, []);
  assert.equal(tasks.jobs.size, 0);
});
test('Gemini browser · locked follow-up target cannot be replaced by a URL or another session', async () => {
  for (const url of ['https://gemini.google.com.other/app', 'file:///x', app + '/a?key=secret', app + '/../../b', 'http://gemini.google.com/app']) {
    assert.throws(() => conversation(url));
  }
  const { tasks, id } = await create({ url: sent.url + '?source=test' });
  tasks.approve(id);
  await assert.rejects(tasks.request({ op: 'claim', owner, id, binding: first }));
  const next = await tasks.request({ op: 'claim', owner, id, binding: sent });
  assert.equal(next.baseline, 1);
});
test('Gemini browser · image mode rejects text, missing, oversized, corrupt and out-of-order chunks', async () => {
  const { env, send } = await setup({ mode: 'image', count: 0 });
  await send('sent', { confirmed: true, count: 0 });
  await assert.rejects(send('begin', { files: [], text: '已经画好了' }));
  const file = Buffer.concat([Buffer.from(image.base64, 'base64'), randomBytes(3 * CHUNK)]);
  const f = { mimeType: image.mimeType, size: file.length, sha256: sha(file) };
  await assert.rejects(send('begin', { files: [{ ...f, size: 17 * 1024 * 1024 }], text: '' }));
  for (const corrupt of [true, false]) {
    await send('begin', { files: [corrupt ? { ...f, sha256: '0'.repeat(64) } : f], text: '' });
    await assert.rejects(send('commit'));
    await assert.rejects(send('write', { index: 0, seq: 1, data: image.base64 }));
    for (let seq = 0; seq * CHUNK < file.length; seq++) {
      const data = file.subarray(seq * CHUNK, (seq + 1) * CHUNK).toString('base64');
      assert.ok(frame({ seq, data }).length < MAX_FRAME);
      await send('write', { index: 0, seq, data });
    }
    if (corrupt) await assert.rejects(send('commit'));
  }
  assert.equal((await send('commit')).saved, true);
  assert.equal(env.assets[0].size, file.length);
  assert.equal(env.project.graph.nodes[1].kind, 'result');
});
test('Gemini browser · native protocol checks mutual proof, partial frames and length', async () => {
  const key = randomBytes(32);
  function start() {
    const received = [];
    const socket = Object.assign(new EventEmitter(), {
      setTimeout() {}, destroy() { this.closed = true; }, write(b) { received.push(b); }
    });
    accept(socket, key, new GeminiTasks(() => {}));
    const nonce = randomBytes(32);
    socket.emit('data', nonce);
    const server = received[0].subarray(0,32);
    const proof = side => createHmac('sha256', key).update(side).update(nonce).update(server).digest();
    assert.deepEqual(received[0].subarray(32), proof('server'));
    return { socket, received, auth: proof('client') };
  }
  const bad = start();
  bad.socket.emit('data', randomBytes(32));
  assert.ok(bad.socket.closed);
  const { socket, received, auth } = start();
  const packet = frame({ op: 'list', owner });
  socket.emit('data', Buffer.concat([auth, packet.subarray(0, 3)]));
  socket.emit('data', packet.subarray(3));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received[1], frame({ ok: true, jobs: [] }));
  socket.emit('data', Buffer.from('ffffffff','hex'));
  assert.ok(socket.closed);
});
test('Gemini browser · interrupted transfer resumes exact offsets and rejects changed sent body', async () => {
  const { send } = await setup({mode:'image',count:0});
  const binding = {...sent,question:sha('我的实际正文')};
  await assert.rejects(send('sent',{binding,count:0,confirmed:true,actualText:'其他正文'}));
  await send('sent',{binding,count:0,confirmed:true,actualText:'我的实际正文'});
  const data=Buffer.concat([Buffer.from(image.base64,'base64'),randomBytes(CHUNK)]);
  const files=[{size:data.length,mimeType:image.mimeType,sha256:sha(data)}];
  assert.deepEqual((await send('begin',{binding,files,text:''})).offsets,[0]);
  await send('write',{binding,index:0,seq:0,data:data.subarray(0,CHUNK).toString('base64')});
  assert.deepEqual((await send('begin',{binding,files,text:''})).offsets,[CHUNK]);
  await assert.rejects(send('write',{binding,index:0,seq:0,data:image.base64}));
  await send('write',{binding,index:0,seq:1,data:data.subarray(CHUNK).toString('base64')});
  assert.equal((await send('commit',{binding})).saved,true);
});
