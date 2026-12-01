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
const diagApi = loadScript("renderer/canvas/failureDiagFormat.js", "__jsbFailureDiagFormat");

test("humanizeReason translates common ChatOpens and Gemini failure codes into actionable Chinese", () => {
  const login = diagApi.humanizeReason("login_required", "redirected to node list");
  assert.match(login.summary, /登录/);
  assert.match(login.action, /重试/);

  const timeout = diagApi.humanizeReason("result_timeout", "");
  assert.match(timeout.summary, /超时/);
  assert.match(timeout.action, /恢复原结果监听/);

  const rateLimit = diagApi.humanizeReason("RATE_LIMIT_429", "");
  assert.match(rateLimit.summary, /频率限制/);

  const urlMismatch = diagApi.humanizeReason("CONVERSATION_URL_MISMATCH", "");
  assert.match(urlMismatch.summary, /对话地址/);
});

test("matchFailureForTask picks the latest matching diagnostic for a taskId/projectId", () => {
  const logs = [
    { t: "10:00:01.000", provider: "chatopens", stage: "login-wait", reason: "login_required", projectId: "proj-1", taskId: "task-a" },
    { t: "10:05:12.000", provider: "chatopens", stage: "send-confirm", reason: "confirm_timeout", projectId: "proj-1", taskId: "task-a" },
    { t: "10:06:00.000", provider: "gemini-mirror", stage: "result-wait", reason: "result_timeout", projectId: "proj-2", taskId: "task-b" }
  ];
  const matched = diagApi.matchFailureForTask(logs, { projectId: "proj-1", taskId: "task-a" });
  assert.ok(matched);
  assert.match(matched.summary, /发送后未收到网页确认/);
  assert.match(matched.meta, /ChatOpens/);
  assert.match(matched.meta, /发送确认/);
  assert.match(matched.meta, /10:05:12/);

  assert.equal(diagApi.matchFailureForTask(logs, { projectId: "proj-1", taskId: "task-missing" }), null);
});

test("commandDeck.js and taskHud.js integrate failureDiagFormat and task quickbar without breaking contracts", () => {
  const html = fs.readFileSync(path.join(root, "renderer", "canvas", "index.html"), "utf8");
  assert.ok(html.includes('./failureDiagFormat.js'), "index.html must load failureDiagFormat.js");

  const deck = fs.readFileSync(path.join(root, "renderer", "canvas", "commandDeck.js"), "utf8");
  assert.match(deck, /jsbFailureDiagLog/);
  assert.match(deck, /__jsbFailureDiagFormat/);
  assert.match(deck, /jsb-fleet-item__diag/);
  assert.match(deck, /has-failed/);

  const hud = fs.readFileSync(path.join(root, "renderer", "canvas", "taskHud.js"), "utf8");
  assert.match(hud, /jsb-task-diag/);
  assert.match(hud, /jsb-task-quickbar/);
  assert.match(hud, /cloneTaskForRerun/);
  assert.match(hud, /__jsbSavePromptFromTask/);
});
