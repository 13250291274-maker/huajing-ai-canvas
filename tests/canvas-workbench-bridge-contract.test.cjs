const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const canvasRoot = path.join(__dirname, "..", "renderer", "canvas");
const html = fs.readFileSync(path.join(canvasRoot, "index.html"), "utf8");
const bundle = fs.readFileSync(path.join(canvasRoot, "assets", "index-DW_kZ87Q.js"), "utf8");
const entry = fs.readFileSync(path.join(canvasRoot, "workbench", "coreWriteGateEntry.mjs"), "utf8");

test("loads the workbench policy before the canvas bundle and preserves the arrange bridge", () => {
  const policyScript = html.indexOf("./canvasWorkbenchBridgePolicy.js");
  const bundleScript = html.indexOf("./workbench/coreWriteGateEntry.mjs");
  assert.ok(policyScript >= 0, "index.html must load the workbench bridge policy");
  assert.ok(bundleScript > policyScript, "the policy must load before the Core gate entry");
  assert.ok(html.indexOf("./coreWriteGate.js") < bundleScript, "the Core write gate must load before the app entry");
  assert.ok(entry.indexOf("await import(\"../assets/index-DW_kZ87Q.js\")") < entry.indexOf("await import(\"./bootstrap.mjs\")"),
    "the entry must preserve canvas then Workbench bootstrap order");

  const arrangeStart = bundle.indexOf("const bridge={getSnapshot:");
  const arrangeEnd = bundle.indexOf(";globalThis.__jsbCanvasArrangeBridge=bridge", arrangeStart);
  assert.ok(arrangeStart >= 0 && arrangeEnd > arrangeStart, "the existing arrange bridge must remain");
  const arrangeBridge = bundle.slice(arrangeStart, arrangeEnd);
  assert.match(arrangeBridge, /getSnapshot:/);
  assert.match(arrangeBridge, /moveNodes:positions=>f\.moveNodes\(positions\)/);
});

test("installs a separate read-only G0 bridge backed by the React project store", () => {
  assert.ok(/createWorkbenchBridge\(/.test(bundle), "the workbench bridge must be created through its policy");
  assert.ok(bundle.includes("__jsbCanvasWorkbenchBridge="), "the workbench bridge must have its own global name");
  assert.ok(/readProject:[^,}]*Nt\.loadProject/.test(bundle), "project queries must use the read-only repository method");
  assert.ok(/createProject:[^,}]*\.createProject/.test(bundle), "project creation must delegate to the React store");
  assert.ok(/openProject:[^,}]*\.openProject/.test(bundle), "project opening must delegate to the React store");
  assert.ok(bundle.includes("refreshCurrentProject:"), "the bridge must expose current-project refresh through the store");
  assert.ok(bundle.includes("canRefreshCurrentProject:"), "refresh must be disabled while a task can write in the background");
  assert.ok(bundle.includes("H0.has(node.status)"), "active task states must block current-project refresh");
  assert.ok(bundle.includes("runGuardedProjectLoad("), "project loads must use the stale-write guard");
  assert.ok(bundle.includes("workbenchWriteTracker.begin()"), "canvas writes must be tracked while pending");
});


test("W01 bridge lists project summaries from the repository and can query current state", () => {
  assert.ok(
    /listProjects:async\(\)=>\(await Nt\.listProjects\(\)\)\.map\(\(\{id,name,updatedAt\}\)=>\(\{id,name,updatedAt\}\)\)/.test(bundle),
    "project navigation must map repository records to summaries"
  );
  assert.match(bundle, /getState:\(\)=>store\.getState\(\)/, "current-project queries must use the React store");
});
