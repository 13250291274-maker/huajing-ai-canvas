"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const modulePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "domain", "galleryPreferences.mjs");
const STORAGE_KEY = "huajing.results-gallery.preferences";
const DEFAULT_PREFERENCES = {
  version: 1,
  newGalleryEnabled: true,
  theme: "dark",
  density: "comfortable",
  sidebarCollapsed: false,
  detailsVisible: true
};

class FakeStorage {
  constructor(value = null) {
    this.value = value;
    this.readError = null;
    this.writeError = null;
    this.lastKey = null;
  }

  getItem(key) {
    this.lastKey = key;
    if (this.readError) throw this.readError;
    return this.value;
  }

  setItem(key, value) {
    this.lastKey = key;
    if (this.writeError) throw this.writeError;
    this.value = value;
  }
}

async function imports() {
  return import(pathToFileURL(modulePath));
}

async function create(storage, options = {}) {
  const { createGalleryPreferences } = await imports();
  return createGalleryPreferences({ storage, ...options });
}

test("get returns the documented defaults when no preference record exists", async () => {
  const storage = new FakeStorage();
  const preferences = await create(storage);

  assert.deepEqual(preferences.get(), DEFAULT_PREFERENCES);
  assert.deepEqual(preferences.getStatus(), { operation: "read", status: "default", message: null });
  assert.equal(storage.lastKey, STORAGE_KEY);
});

test("get reads version 1 fields and ignores unknown fields", async () => {
  const storage = new FakeStorage(JSON.stringify({
    version: 1,
    newGalleryEnabled: false,
    theme: "light",
    density: "compact",
    sidebarCollapsed: true,
    detailsVisible: false,
    futureToggle: "ignored"
  }));
  const preferences = await create(storage);

  assert.deepEqual(preferences.get(), {
    version: 1,
    newGalleryEnabled: false,
    theme: "light",
    density: "compact",
    sidebarCollapsed: true,
    detailsVisible: false
  });
  assert.equal(preferences.getStatus().status, "loaded");
});

test("corrupt JSON recovers to defaults with an explanatory read status", async () => {
  const preferences = await create(new FakeStorage("{broken"));

  assert.deepEqual(preferences.get(), DEFAULT_PREFERENCES);
  assert.deepEqual(preferences.getStatus(), {
    operation: "read",
    status: "recovered",
    message: "画廊偏好记录已损坏，已恢复默认设置。"
  });
});

test("unsupported versions recover to defaults", async () => {
  const storage = new FakeStorage(JSON.stringify({ ...DEFAULT_PREFERENCES, version: 2, theme: "light" }));
  const preferences = await create(storage);

  assert.deepEqual(preferences.get(), DEFAULT_PREFERENCES);
  assert.match(preferences.getStatus().message, /版本/);
});

test("unknown values fall back field by field to documented defaults", async () => {
  const storage = new FakeStorage(JSON.stringify({
    version: 1,
    newGalleryEnabled: false,
    theme: "sepia",
    density: "spacious",
    sidebarCollapsed: "yes",
    detailsVisible: false
  }));
  const preferences = await create(storage);

  assert.deepEqual(preferences.get(), {
    version: 1,
    newGalleryEnabled: false,
    theme: "dark",
    density: "comfortable",
    sidebarCollapsed: false,
    detailsVisible: false
  });
  assert.equal(preferences.getStatus().status, "recovered");
  assert.match(preferences.getStatus().message, /无效/);
});

test("update persists only known fields and returns the normalized preferences", async () => {
  const storage = new FakeStorage(JSON.stringify({
    version: 1,
    newGalleryEnabled: true,
    theme: "dark",
    density: "comfortable",
    sidebarCollapsed: false,
    detailsVisible: true
  }));
  const preferences = await create(storage);
  const result = preferences.update({ theme: "light", density: "compact", futureToggle: true });
  const expected = { ...DEFAULT_PREFERENCES, theme: "light", density: "compact" };

  assert.deepEqual(result, expected);
  assert.deepEqual(JSON.parse(storage.value), expected);
  assert.deepEqual(preferences.getStatus(), { operation: "write", status: "saved", message: null });
});

test("reset persists and returns the documented defaults", async () => {
  const storage = new FakeStorage(JSON.stringify({ ...DEFAULT_PREFERENCES, theme: "light" }));
  const preferences = await create(storage);

  assert.deepEqual(preferences.reset(), DEFAULT_PREFERENCES);
  assert.deepEqual(JSON.parse(storage.value), DEFAULT_PREFERENCES);
  assert.equal(preferences.getStatus().status, "saved");
});

test("read failure returns defaults without throwing and exposes an explanatory status", async () => {
  const storage = new FakeStorage();
  storage.readError = new Error("blocked");
  const preferences = await create(storage);

  assert.deepEqual(preferences.get(), DEFAULT_PREFERENCES);
  assert.deepEqual(preferences.getStatus(), {
    operation: "read",
    status: "unavailable",
    message: "无法读取画廊偏好，已使用默认设置。"
  });
});

test("write failure returns the old preferences without throwing and exposes an explanatory status", async () => {
  const oldPreferences = { ...DEFAULT_PREFERENCES, theme: "light" };
  const storage = new FakeStorage(JSON.stringify(oldPreferences));
  const preferences = await create(storage);
  storage.writeError = new Error("blocked");

  assert.deepEqual(preferences.update({ theme: "dark" }), oldPreferences);
  assert.deepEqual(preferences.getStatus(), {
    operation: "write",
    status: "unavailable",
    message: "无法保存画廊偏好，当前设置未保存。"
  });
});

test("a supplied key isolates the preference record", async () => {
  const storage = new FakeStorage();
  const preferences = await create(storage, { key: "test.gallery.preferences" });

  preferences.update({ theme: "light" });
  assert.equal(storage.lastKey, "test.gallery.preferences");
});
