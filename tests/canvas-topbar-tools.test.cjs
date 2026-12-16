const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'canvasHooks.js'), 'utf8');
const promptSource = source.match(/function injectPromptLibButton\(actions\) \{[\s\S]*?\n  \}/)?.[0];
const toolbarSource = source.match(/function injectTopbarTools\(\) \{[\s\S]*?\n  \}\n\n    \/\/ ---------- A4/)?.[0]?.replace(/\n\n    \/\/ ---------- A4[\s\S]*$/, '');
const scanSource = source.match(/function scan\(roots = \[\], full = false\) \{[\s\S]*?\n  \}\n\n  function observe\(\)/)?.[0]?.replace(/\n\n  function observe\(\)$/, '');
const observeSource = source.match(/function observe\(\) \{[\s\S]*?\n  \}\n\n  function refreshTaskSetting/)?.[0]?.replace(/\n\n  function refreshTaskSetting[\s\S]*$/, '');
assert.ok(promptSource, 'canvas hooks must define prompt library injection');
assert.ok(toolbarSource, 'canvas hooks must define top-bar injection');
assert.ok(scanSource, 'canvas hooks must define the scheduler scan callback');
assert.ok(observeSource, 'canvas hooks must define the scheduler observer path');

function createHarness() {
  const callbacks = { prompt: 0, adapter: 0 };
  let actions = null;
  const createActions = () => ({
    children: [],
    querySelector(selector) {
      if (!selector.startsWith('#')) return null;
      return this.children.find((child) => child.id === selector.slice(1)) || null;
    },
    prepend(element) {
      element.parentElement = this;
      this.children.unshift(element);
    }
  });
  const document = {
    querySelector(selector) {
      return selector === '.topbar-actions' ? actions : null;
    },
    createElement(tagName) {
      return {
        tagName: tagName.toUpperCase(),
        style: {},
        className: '',
        setAttribute() {},
        addEventListener() {}
      };
    }
  };
  const context = {
    document,
    openPromptLibraryPanel() { callbacks.prompt += 1; },
    openAdapterPanel() { callbacks.adapter += 1; }
  };
  vm.runInNewContext(`${promptSource}\n${toolbarSource}`, context);
  return {
    callbacks,
    mountTopbar() { actions = createActions(); return actions; },
    get actions() { return actions; },
    injectTopbarTools: context.injectTopbarTools
  };
}

function createSchedulerHarness() {
  const harness = createHarness();
  const registrations = [];
  const existingTaskCard = {};
  const scannedProviderCards = [];
  const context = {
    document: {
      querySelector: (selector) => selector === '.topbar-actions' ? harness.actions : null,
      querySelectorAll: (selector) => selector === '.task-card' ? [existingTaskCard] : [],
      createElement(tagName) {
        return {
          tagName: tagName.toUpperCase(),
          style: {},
          className: '',
          setAttribute() {},
          addEventListener() {}
        };
      }
    },
    window: { addEventListener() {} },
    Node: { ELEMENT_NODE: 1 },
    __jsbDomScheduler: {
      register(id, callback, options) {
        registrations.push({ id, callback, options });
      }
    },
    injectAiProviderSelect(card) { scannedProviderCards.push(card); },
    injectDownloadButton() {},
    injectMirrorSelect() {},
    injectRefModeSelect() {},
    injectAspectVariantButton() {},
    openPromptLibraryPanel() { harness.callbacks.prompt += 1; },
    openAdapterPanel() { harness.callbacks.adapter += 1; }
  };
  vm.runInNewContext(`${promptSource}\n${toolbarSource}\n${scanSource}\n${observeSource}`, context);
  return { harness, observe: context.observe, registrations, existingTaskCard, scannedProviderCards };
}

test('late-mounted top bar gets both existing entries and each callback works', () => {
  const harness = createHarness();

  harness.injectTopbarTools();
  assert.equal(harness.actions, null);
  harness.mountTopbar();
  harness.injectTopbarTools();

  assert.deepEqual(harness.actions.children.map((child) => child.id), ['jsb-prompt-lib', 'jsb-tools']);
  harness.actions.children.find((child) => child.id === 'jsb-prompt-lib').onclick();
  harness.actions.children.find((child) => child.id === 'jsb-tools').onclick();
  assert.deepEqual(harness.callbacks, { prompt: 1, adapter: 1 });
});

test('repeated scans after React child replacement keep exactly one of each entry', () => {
  const harness = createHarness();
  harness.mountTopbar();
  harness.injectTopbarTools();
  harness.actions.children = [];

  harness.injectTopbarTools();
  harness.injectTopbarTools();

  assert.equal(harness.actions.children.filter((child) => child.id === 'jsb-prompt-lib').length, 1);
  assert.equal(harness.actions.children.filter((child) => child.id === 'jsb-tools').length, 1);
});

test('an existing tools button does not block recovery of a missing prompt library button', () => {
  const harness = createHarness();
  harness.mountTopbar();
  harness.injectTopbarTools();
  harness.actions.children = harness.actions.children.filter((child) => child.id === 'jsb-tools');

  harness.injectTopbarTools();

  assert.equal(harness.actions.children.filter((child) => child.id === 'jsb-prompt-lib').length, 1);
  assert.equal(harness.actions.children.filter((child) => child.id === 'jsb-tools').length, 1);
});

test('dom scheduler dispatch mounts both entries after a late top bar mutation', () => {
  const { harness, observe, registrations } = createSchedulerHarness();

  observe();
  assert.equal(registrations.length, 1);
  assert.deepEqual(Array.from(registrations[0].options.selectors), ['.topbar-actions', '.media-node', '.task-card', '.text-result-node']);
  assert.equal(harness.actions, null);

  const actions = harness.mountTopbar();
  registrations[0].callback({ roots: [actions] });

  assert.deepEqual(actions.children.map((child) => child.id), ['jsb-prompt-lib', 'jsb-tools']);
});

test('initial full scan adds a platform selector to task cards already in the DOM', () => {
  const { observe, existingTaskCard, scannedProviderCards } = createSchedulerHarness();

  observe();

  assert.deepEqual(scannedProviderCards, [existingTaskCard]);
});
