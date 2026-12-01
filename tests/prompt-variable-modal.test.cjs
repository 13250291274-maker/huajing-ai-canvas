const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
function loadScript(relPath, exportKey) {
  const code = fs.readFileSync(path.join(root, relPath), "utf8");
  const ctx = {};
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInNewContext(code, ctx, { filename: relPath });
  return ctx[exportKey];
}
const varApi = loadScript("renderer/canvas/promptVariableModal.js", "__jsbPromptVariables");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); }
  };
}

test("extractVariables returns ordered unique variable names and ignores empty/overlong brackets", () => {
  const text = "为【品牌名】的【产品名称】生成一张【主色调】主图，再次强调【品牌名】质感，忽略【】和【这是一个超过二十四个字符的超级长括号描述内容不会被当作变量】。";
  assert.deepEqual(Array.from(varApi.extractVariables(text)), ["品牌名", "产品名称", "主色调"]);
  assert.deepEqual(Array.from(varApi.extractVariables("普通提示词不含变量")), []);
});

test("fillVariables replaces filled placeholders and preserves blank ones", () => {
  const tpl = "【品牌名】的【产品名称】放在【场景】中，突出【卖点】";
  const filled = varApi.fillVariables(tpl, {
    品牌名: "花西子",
    产品名称: "空气蜜粉",
    场景: "   "
  });
  assert.equal(filled, "花西子的空气蜜粉放在【场景】中，突出【卖点】");
});

test("saveVarHistory and loadVarHistory persist recent values and respect storage isolation", () => {
  const storage = createMemoryStorage();
  varApi.saveVarHistory({ 品牌名: "观夏", 主色调: "暖白玉色" }, storage);
  varApi.saveVarHistory({ 主色调: "墨绿金边", 风格: "轻奢国风" }, storage);
  const loaded = Object.assign({}, varApi.loadVarHistory(storage));
  assert.deepEqual(loaded, {
    品牌名: "观夏",
    主色调: "墨绿金边",
    风格: "轻奢国风"
  });
});

test("index.html loads promptVariableModal.js before canvasHooks.js and canvasHooks integrates it", () => {
  const html = fs.readFileSync(path.join(root, "renderer", "canvas", "index.html"), "utf8");
  const varIdx = html.indexOf('./promptVariableModal.js');
  const hooksIdx = html.indexOf('./canvasHooks.js');
  assert.ok(varIdx > 0, "index.html must load promptVariableModal.js");
  assert.ok(varIdx < hooksIdx, "promptVariableModal.js must load before canvasHooks.js");

  const hooks = fs.readFileSync(path.join(root, "renderer", "canvas", "canvasHooks.js"), "utf8");
  assert.match(hooks, /__jsbPromptVariables/);
  assert.match(hooks, /openVariableModal/);
  assert.match(hooks, /__jsbSavePromptFromTask/);
});
