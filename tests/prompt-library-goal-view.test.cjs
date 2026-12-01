const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");
const hooks = fs.readFileSync(path.join(root, "renderer", "canvas", "canvasHooks.js"), "utf8");
const index = fs.readFileSync(path.join(root, "renderer", "canvas", "index.html"), "utf8");
const imageControl = fs.readFileSync(path.join(root, "renderer", "canvas", "imageControlPanel.js"), "utf8");

test("loads the local goal-search helper before the prompt-library panel", () => {
  const searchIndex = index.indexOf("promptLibraryGoalSearch.js");
  const hooksIndex = index.indexOf("canvasHooks.js");

  assert.notEqual(searchIndex, -1);
  assert.ok(searchIndex < hooksIndex);
});

test("opens the prompt library in task-goal mode by default", () => {
  assert.ok(hooks.includes("按任务找词"));
  assert.ok(/viewMode:\s*options\.mode\s*===\s*["']phrase-composer["']\s*\?\s*["']composer["']\s*:\s*["']goals["']/.test(hooks));
});

test("keeps explicit routes to the full library and phrase composer", () => {
  assert.ok(hooks.includes("全部词条"));
  assert.ok(hooks.includes("短语组合"));
  assert.ok(/mode:\s*["']phrase-composer["']/.test(imageControl));
});

test("uses local goal search for the new task-goal result view", () => {
  assert.ok(hooks.includes("__jsbPromptLibraryGoalSearch"));
  assert.ok(/searchItems\(items,\s*q,/.test(hooks));
  assert.ok(hooks.includes("追加到任务"));
  assert.ok(hooks.includes("替换提示词"));
});

test("applies local synonym search inside the phrase-composer view too", () => {
  assert.ok(/searchItems\(items,\s*query,\s*["']{2}/.test(hooks));
});
