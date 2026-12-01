'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const protocolSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'protocol.js'), 'utf8');
const contentTypeSource = protocolSource.match(/function contentTypeFor\(filePath\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(contentTypeSource, 'protocol should define its local file MIME type resolver');
const contentTypeFor = vm.runInNewContext(`${contentTypeSource}\ncontentTypeFor`, { path });

async function loadProtocolHandler(t) {
  const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'jsb-protocol-'));
  const sourceDirectory = path.join(root, 'src');
  const canvasRoot = path.join(root, 'renderer', 'canvas');
  await fsPromises.mkdir(sourceDirectory, { recursive: true });
  await fsPromises.mkdir(canvasRoot, { recursive: true });
  t.after(() => fsPromises.rm(root, { recursive: true, force: true }));

  let requestHandler;
  const protocol = {
    registerSchemesAsPrivileged() {},
    handle(scheme, handler) {
      assert.equal(scheme, 'jsb');
      requestHandler = handler;
    }
  };
  const module = { exports: {} };
  const context = {
    require: (name) => (name === 'electron' ? { protocol } : require(name)),
    module,
    exports: module.exports,
    __dirname: sourceDirectory,
    URL,
    Response
  };
  vm.createContext(context);
  vm.runInContext(protocolSource, context);
  module.exports.registerJsbScheme();
  module.exports.registerCanvasProtocol();
  return { canvasRoot, root, requestHandler };
}

test('serves JavaScript module files with a browser-importable MIME type', () => {
  assert.equal(contentTypeFor('background.js'), 'text/javascript; charset=utf-8');
  assert.equal(contentTypeFor('agentTestApprovalPolicy.mjs'), 'text/javascript; charset=utf-8');
});

test('local canvas protocol allows GET and HEAD but rejects other methods', async (t) => {
  const { canvasRoot, requestHandler } = await loadProtocolHandler(t);
  await fsPromises.writeFile(path.join(canvasRoot, 'index.html'), 'canvas');

  const getResponse = await requestHandler({ method: 'GET', url: 'jsb://canvas/index.html' });
  const headResponse = await requestHandler({ method: 'HEAD', url: 'jsb://canvas/index.html' });
  const postResponse = await requestHandler({ method: 'POST', url: 'jsb://canvas/index.html' });

  assert.equal(getResponse.status, 200);
  assert.equal(await getResponse.text(), 'canvas');
  assert.equal(headResponse.status, 200);
  assert.equal(await headResponse.text(), '');
  assert.equal(postResponse.status, 405);
});

test('local canvas protocol rejects encoded paths that escape its root', async (t) => {
  const { root, requestHandler } = await loadProtocolHandler(t);
  const outsidePath = path.join(root, 'renderer', 'secret.txt');
  await fsPromises.writeFile(outsidePath, 'secret');
  const relativeTraversal = encodeURIComponent(`..${path.sep}secret.txt`);

  const response = await requestHandler({
    method: 'GET',
    url: `jsb://canvas/${relativeTraversal}`
  });

  assert.equal(response.status, 403);
});

test('local canvas protocol rejects symlinks that resolve outside its root', async (t) => {
  const { canvasRoot, root, requestHandler } = await loadProtocolHandler(t);
  const outsideDirectory = path.join(root, 'outside');
  const symlinkPath = path.join(canvasRoot, 'external');
  await fsPromises.mkdir(outsideDirectory);
  await fsPromises.writeFile(path.join(outsideDirectory, 'secret.txt'), 'secret');
  try {
    await fsPromises.symlink(outsideDirectory, symlinkPath, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'UNKNOWN'].includes(error.code)) {
      t.skip(`directory symlink creation is unavailable: ${error.code}`);
      return;
    }
    throw error;
  }

  const response = await requestHandler({ method: 'GET', url: 'jsb://canvas/external/secret.txt' });
  assert.equal(response.status, 403);
});
