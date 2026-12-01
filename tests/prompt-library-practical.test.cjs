const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const practicalPath = path.join(root, "renderer", "canvas", "promptLibraryPractical.js");
const hooksPath = path.join(root, "renderer", "canvas", "canvasHooks.js");
const indexPath = path.join(root, "renderer", "canvas", "index.html");

test("practical Chinese prompt library defines 4 commercial scenarios and 60+ unique Chinese templates", () => {
  const ctx = { globalThis: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(practicalPath, "utf8"), ctx);
  const lib = ctx.globalThis.__jsbPromptLibraryPractical;
  assert.ok(lib && lib.group && lib.group.id === "practical");
  assert.equal(lib.categories.length, 4);
  assert.deepEqual(
    Array.from(lib.categories, (c) => c.id),
    ["practical-ecommerce", "practical-poster", "practical-edit", "practical-model"]
  );
  assert.ok(lib.items.length >= 60, `expected >= 60 practical templates, got ${lib.items.length}`);

  const ids = new Set();
  for (const item of lib.items) {
    assert.ok(item.i && item.i.startsWith("practical."), `invalid practical id: ${item.i}`);
    assert.equal(ids.has(item.i), false, `duplicate practical id: ${item.i}`);
    ids.add(item.i);
    assert.equal(item.g, "practical");
    assert.ok(/[\u4e00-\u9fa5]/.test(item.t), `title must be Chinese: ${item.t}`);
    assert.ok((item.x.match(/[\u4e00-\u9fa5]/g) || []).length >= 25, `prompt content must be substantive Chinese: ${item.i}`);
    assert.ok(Array.isArray(item.k) && item.k.length >= 2, `tags required for ${item.i}`);
  }
  for (const cat of lib.categories) {
    const count = lib.items.filter((it) => it.cid === cat.id).length;
    assert.ok(count >= 12, `category ${cat.id} should have >= 12 templates, got ${count}`);
  }
});

test("index.html loads promptLibraryPractical.js before canvasHooks.js and hooks upgrades to v5", () => {
  const html = fs.readFileSync(indexPath, "utf8");
  const hooks = fs.readFileSync(hooksPath, "utf8");
  const practicalIdx = html.indexOf("promptLibraryPractical.js");
  const hooksIdx = html.indexOf("canvasHooks.js");
  assert.ok(practicalIdx >= 0 && hooksIdx > practicalIdx);
  assert.match(hooks, /var PROMPT_LIB_VERSION = 5;/);
  assert.ok(hooks.includes("实战模板"));
  assert.ok(hooks.includes("我的常用"));
  assert.ok(hooks.includes("＋ 存当前任务词"));
  assert.ok(hooks.includes("全部词条"));
});

test("mergePromptLibrary preserves 100% of user custom prompts across v4 -> v5 upgrade", () => {
  const hooks = fs.readFileSync(hooksPath, "utf8");
  const start = hooks.indexOf("  function mergePromptLibrary(");
  const end = hooks.indexOf("  function loadPromptLibrary(", start);
  assert.ok(start >= 0 && end > start, "mergePromptLibrary must exist");

  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(`${hooks.slice(start, end)}\nthis.mergePromptLibrary = mergePromptLibrary;`, ctx);

  const officialV5 = [
    { id: "practical.ecom.hero-studio", group: "practical", title: "高点击商业主图", content: "中文实战词" },
    { id: "atom.framing.wide", group: "atom", title: "远景", content: "wide shot" }
  ];
  const storedV4 = [
    { id: "atom.framing.wide", group: "atom", title: "旧远景", content: "old wide" },
    { id: "custom.1700000000", group: "biz", title: "我自建的透明PNG词", content: "完整设计展示改为大部分以AICG制作，导出PNG透明图" },
    { id: "user-my-favorite-1", group: "recipe", title: "我的专属配色词", content: "保留主体换高级莫兰迪色背景" }
  ];

  const merged = ctx.mergePromptLibrary(storedV4, officialV5);
  assert.equal(merged.length, 4);
  assert.equal(merged.find((x) => x.id === "practical.ecom.hero-studio")?.title, "高点击商业主图");
  assert.equal(merged.find((x) => x.id === "atom.framing.wide")?.content, "wide shot");
  assert.equal(
    merged.find((x) => x.id === "custom.1700000000")?.content,
    "完整设计展示改为大部分以AICG制作，导出PNG透明图"
  );
  assert.equal(merged.find((x) => x.id === "user-my-favorite-1")?.title, "我的专属配色词");
});
