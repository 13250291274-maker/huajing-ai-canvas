const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const policyPath = path.join(__dirname, "..", "renderer", "canvas", "imageControlPolicy.js");
const source = fs.readFileSync(policyPath, "utf8");
const commonJsModule = { exports: {} };
new Function("module", source)(commonJsModule);
const policy = commonJsModule.exports;

test("exports independent storage keys and stable built-in catalog IDs", () => {
  assert.deepEqual(policy.STORAGE_KEYS, {
    customPresets: "jsbImageControlCustomPresets",
    customStyles: "jsbImageControlCustomStyles",
    favorites: "jsbImageControlFavorites",
    recents: "jsbImageControlRecent",
    cameraSets: "jsbImageControlCameraSets",
  });
  assert.equal(globalThis.__jsbImageControlPolicy, policy);

  for (const catalog of [policy.FILTER_CATALOG, policy.FUNCTION_CATALOG, policy.STYLE_CATALOG]) {
    assert.ok(Array.isArray(catalog) && catalog.length > 0);
    const ids = catalog.map((item) => item.id);
    assert.ok(ids.every((id) => typeof id === "string" && id.trim()));
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(catalog.every((item) => item.name && item.category && item.prompt && item.previewKey));
  }

  for (const group of ["cameras", "lenses", "focalLengths", "apertures"]) {
    assert.ok(Array.isArray(policy.CAMERA_CATALOG[group]) && policy.CAMERA_CATALOG[group].length > 0);
    assert.ok(policy.CAMERA_CATALOG[group].every((item) => item.id && item.name));
  }
  assert.ok(policy.CAMERA_CATALOG.initial);
});

test("also exposes the same API when loaded as a browser script", () => {
  const context = {};
  vm.runInNewContext(source, context, { filename: "imageControlPolicy.js" });
  assert.ok(context.__jsbImageControlPolicy);
  assert.deepEqual(Object.keys(context.__jsbImageControlPolicy).sort(), Object.keys(policy).sort());
});

test("appends trimmed prompts while preserving existing content", () => {
  assert.equal(policy.appendPrompt("  existing prompt  ", "  added prompt  "), "existing prompt\n\nadded prompt");
  assert.equal(policy.appendPrompt(" \n ", "  added prompt  "), "added prompt");
  assert.equal(policy.appendPrompt(" existing prompt ", " \n "), "existing prompt");
});

test("does not append a fragment already present as a complete normalized block", () => {
  assert.equal(policy.appendPrompt("first prompt\r\n\r\n  added prompt  \r\n", "added prompt"), "first prompt\r\n\r\n  added prompt");
  assert.equal(policy.appendPrompt("an added prompt variant", "added prompt"), "an added prompt variant\n\nadded prompt");
});

test("builds a custom preset from non-empty trimmed prefix and suffix", () => {
  assert.equal(policy.buildCustomPresetPrompt("  prefix  ", "  suffix  "), "prefix\n\nsuffix");
  assert.equal(policy.buildCustomPresetPrompt("  prefix  ", "  "), "prefix");
  assert.equal(policy.buildCustomPresetPrompt(" ", "  suffix  "), "suffix");
  assert.equal(policy.buildCustomPresetPrompt(" ", "\n"), "");
});

test("returns no camera prompt when camera controls are disabled", () => {
  assert.equal(policy.cameraPrompt({ enabled: false, camera: "full-frame", lens: "prime-50", focalLength: "50mm", aperture: "f2.8" }), "");
  assert.equal(policy.cameraPrompt(null), "");
});

test("formats an enabled camera selection as a Chinese description", () => {
  const prompt = policy.cameraPrompt({
    enabled: true,
    camera: policy.CAMERA_CATALOG.initial.camera,
    lens: policy.CAMERA_CATALOG.initial.lens,
    focalLength: policy.CAMERA_CATALOG.initial.focalLength,
    aperture: policy.CAMERA_CATALOG.initial.aperture,
  });
  assert.match(prompt, /相机|摄影/);
  assert.ok(prompt.length > 0);
});

test("returns empty safe lists for malformed local values", () => {
  for (const validate of [
    policy.validateCustomPresets,
    policy.validateCustomStyles,
    policy.validateFavorites,
    policy.validateRecents,
    policy.validateCameraSets,
  ]) {
    assert.equal(typeof validate, "function");
    assert.deepEqual(validate({ corrupted: true }), []);
    assert.deepEqual(validate(null), []);
  }
});

test("validates custom preset and style records while preserving unique stable IDs", () => {
  assert.deepEqual(policy.validateCustomPresets([
    { id: "preset-1", name: "  Studio  ", prefix: "  warm light ", suffix: " preserve texture  " },
    { id: "preset-1", name: "duplicate", prefix: "ignored", suffix: "ignored" },
    { id: "", name: "missing id", prefix: "x", suffix: "y" },
  ]), [{ id: "preset-1", name: "Studio", prefix: "warm light", suffix: "preserve texture" }]);

  assert.deepEqual(policy.validateCustomStyles([
    { id: "style-1", name: "  Soft portrait ", category: "真人", prompt: "  soft light  " },
    { id: "style-2", name: "bad category", category: "unknown", prompt: "ignored" },
  ]), [{ id: "style-1", name: "Soft portrait", category: "真人", prompt: "soft light" }]);
});

test("validates favorites, recent records, and saved camera sets", () => {
  assert.deepEqual(policy.validateFavorites([" filter-film ", "filter-film", "", null, "custom-style-1"]), ["filter-film", "custom-style-1"]);
  assert.deepEqual(policy.validateRecents([
    { id: "style-1", kind: "style", usedAt: 1700000000000 },
    { id: "style-1", kind: "style", usedAt: 1800000000000 },
    { id: "custom-style-1", kind: "customStyle", usedAt: 1700000000000 },
    { id: "bad", kind: "unknown", usedAt: 1800000000000 },
  ]), [
    { id: "style-1", kind: "style", usedAt: 1700000000000 },
    { id: "custom-style-1", kind: "customStyle", usedAt: 1700000000000 },
  ]);
  assert.deepEqual(policy.validateCameraSets([
    { id: "camera-set-1", name: "  Portrait  ", camera: "camera-standard", lens: "lens-prime", focalLength: "50mm", aperture: "f2.8", enabled: true },
    { id: "bad", name: "Missing choice", camera: "unknown", lens: "lens-prime", focalLength: "50mm", aperture: "f2.8", enabled: true },
  ]), [{ id: "camera-set-1", name: "Portrait", camera: "camera-standard", lens: "lens-prime", focalLength: "50mm", aperture: "f2.8", enabled: true }]);
});
