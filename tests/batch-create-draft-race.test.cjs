const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'batchCreate.js'), 'utf8');
const saveDraftSource = source.match(/async function saveDraft\(panel\) \{[\s\S]*?\n  \}/)?.[0];
const clearDraftSource = source.match(/async function clearDraft\(projectId\) \{[\s\S]*?\n  \}/)?.[0];
const consumeDraftSource = source.match(/async function consumeDraft\(panel, projectId\) \{[\s\S]*?\n  \}/)?.[0];
assert.ok(saveDraftSource, 'batchCreate must define saveDraft');
assert.ok(clearDraftSource, 'batchCreate must define clearDraft');
assert.ok(consumeDraftSource, 'batchCreate must define consumeDraft');

function createHarness() {
  const projectId = 'project-1';
  const file = { name: 'reference.png', size: 1, type: 'image/png', lastModified: 1 };
  const latestFile = { name: 'latest.png', size: 2, type: 'image/png', lastModified: 2 };
  const panel = {
    __jsbDraftConsumed: false,
    __jsbDraftImageSignature: ''
  };
  const storage = {};
  const setCalls = [];
  let pendingSet = null;
  let imageRecords = [];
  let currentDraft = { batchText: 'prompt' };
  let currentFiles = [file];
  const context = {
    chrome: {
      storage: {
        local: {
          set(values) {
            return new Promise((resolve) => {
              const call = {
                resolve: () => {
                  Object.assign(storage, values);
                  pendingSet = null;
                  resolve();
                }
              };
              setCalls.push(call);
              pendingSet = call;
            });
          },
          remove(key) {
            delete storage[key];
            return Promise.resolve();
          }
        }
      }
    },
    currentProjectId: () => projectId,
    draftPolicy: () => ({ draftKey: (id) => `draft:${id}` }),
    collectDraft: () => ({ ...currentDraft }),
    selectedSequentialFiles: () => currentFiles,
    imageSignature: (files) => files.map((entry) => entry.name).join(','),
    replaceImageRecords: async (_id, files) => {
      imageRecords = [...files];
    },
    setSequentialFeedback() {},
    window: { clearTimeout() {} },
    console
  };
  vm.createContext(context);
  const saveDraft = vm.runInContext(`(${saveDraftSource})`, context);
  const clearDraft = vm.runInContext(`(${clearDraftSource})`, context);
  context.clearDraft = clearDraft;
  const consumeDraft = vm.runInContext(`(${consumeDraftSource})`, context);
  return {
    panel,
    projectId,
    latestFile,
    saveDraft,
    consumeDraft,
    storage,
    setCalls,
    setState(draft, files) {
      currentDraft = { ...draft };
      currentFiles = files;
    },
    get imageRecords() { return imageRecords; },
    get pendingSet() { return pendingSet; }
  };
}

test('consumeDraft waits for an in-flight save and leaves storage and image records cleared', async () => {
  const harness = createHarness();
  const savePromise = harness.saveDraft(harness.panel);
  assert.ok(harness.pendingSet, 'saveDraft should have an in-flight storage write');

  let consumeSettled = false;
  const consumePromise = harness.consumeDraft(harness.panel, harness.projectId).then(() => {
    consumeSettled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(consumeSettled, false, 'consumeDraft must wait for the pending save');

  harness.pendingSet.resolve();
  await Promise.all([savePromise, consumePromise]);
  assert.equal(harness.storage['draft:project-1'], undefined);
  assert.deepEqual(harness.imageRecords, []);
});

test('concurrent saves serialize writes and keep the latest draft and image records', async () => {
  const harness = createHarness();
  const firstSave = harness.saveDraft(harness.panel);
  harness.setState({ batchText: 'latest prompt' }, [harness.latestFile]);
  const latestSave = harness.saveDraft(harness.panel);
  assert.equal(harness.setCalls.length, 1, 'the latest save must wait for the earlier write');

  harness.setCalls[0].resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.setCalls.length, 2);
  harness.setCalls[1].resolve();
  await Promise.all([firstSave, latestSave]);

  assert.deepEqual(harness.storage['draft:project-1'], { batchText: 'latest prompt' });
  assert.deepEqual(harness.imageRecords, [harness.latestFile]);
});
