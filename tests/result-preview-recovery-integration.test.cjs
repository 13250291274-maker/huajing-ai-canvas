const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const canvasRoot = path.join(__dirname, "..", "renderer", "canvas");
const html = fs.readFileSync(path.join(canvasRoot, "index.html"), "utf8");
const bundle = fs.readFileSync(path.join(canvasRoot, "assets", "index-DW_kZ87Q.js"), "utf8");
const background = fs.readFileSync(path.join(canvasRoot, "background.js"), "utf8");

test("persisted task results restore missing local assets before refreshing image previews", () => {
  const recoveryScript = html.indexOf('src="./resultAssetRecoveryPolicy.js"');
  const refreshScript = html.indexOf('src="./canvasRefreshPolicy.js"');
  const canvasBundle = html.indexOf('src="./workbench/coreWriteGateEntry.mjs"');
  assert.ok(recoveryScript >= 0, "result recovery policy must load in the canvas");
  assert.ok(refreshScript >= 0, "canvas refresh policy must load in the canvas");
  assert.ok(canvasBundle > recoveryScript, "result recovery policy must load before the gated canvas entry");
  assert.ok(canvasBundle > refreshScript, "canvas refresh policy must load before the gated canvas entry");

  assert.match(bundle, /recoverMissingResultAssets\(U,C,H,Nt\.database\.assets\)/);
  assert.match(bundle, /if\(C\.type==="TASK_RESULT"\)\{refresh\.canvasAckOnQueue=true;return enqueueRefresh\(\)\.then\(/);
  assert.match(bundle, /if\(C\.type==="TASK_RESULT"\)recovered=await globalThis\.__jsbResultAssetRecoveryPolicy\?\.recoverMissingResultAssets/);
  assert.match(bundle, /Nt\.loadAsset\(y\.assetId\)\.then\(o=>\[y\.assetId,o\?URL\.createObjectURL\(o\):""\]\)\.catch\(\(\)=>\[y\.assetId,""\]\)/);
  assert.match(bundle, /createRefreshQueue\(\)/);
  assert.match(bundle, /const enqueueRefresh=\(\)=>canvasRefreshQueue\?canvasRefreshQueue\(refresh\):refresh\(\)/);
  assert.match(bundle, /mergeAssetUrls\(s\(\)\.assetUrls,H\)/);
  assert.match(bundle, /recordRefreshDiagnostic/);
  assert.match(bundle, /"message-received"/);
  assert.match(bundle, /"refresh-error"/);
});

test("task results require a canvas receipt and duplicate deliveries can replay it", () => {
  assert.match(bundle, /canvasQueued:applied===true/);
  assert.match(background, /isCanvasQueuedAck\(response\)/);
  const duplicateResultBranch = background.match(/if \(duplicateResult\)[\s\S]{0,500}/)?.[0] || "";
  assert.match(duplicateResultBranch, /broadcast\(\{\s*\.\.\.message,\s*conversationUrl,\s*persisted: true,\s*resultMetadata: taskResultMetadata\(project, message\)\s*\}\)/);
});

test("persisted project updates refresh the canvas after stitched output is stored", () => {
  assert.match(background, /notifyProjectUpdated:\s*\(projectId, batchId\)\s*=>\s*broadcast\(\{\s*type:\s*"TASK_STATUS",\s*projectId,\s*taskId:\s*batchId,\s*persisted:\s*true\s*\}\)/);
  assert.match(bundle, /"TASK_STATUS"/);
  assert.match(bundle, /if\(!E0\(C\)\|\|!\("persisted"in C\)\|\|!C\.persisted\|\|C\.projectId!==s\(\)\.project\?\.id\)return false/);
  assert.match(bundle, /void enqueueRefresh\(\)\.catch\(error=>console\.error\("Canvas project refresh failed:",error\)\)/);
});
