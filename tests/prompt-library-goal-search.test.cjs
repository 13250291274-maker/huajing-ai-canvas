const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "renderer", "canvas", "promptLibraryGoalSearch.js");
const promptTagsPath = path.join(__dirname, "..", "renderer", "canvas", "imageControlPromptTags.js");

function loadSearch() {
  const context = { module: { exports: {} } };
  context.globalThis = context;
  if (fs.existsSync(sourcePath)) {
    vm.runInNewContext(fs.readFileSync(sourcePath, "utf8"), context, { filename: sourcePath });
  }
  return context.__jsbPromptLibraryGoalSearch || context.module.exports;
}

function ids(items) {
  return Array.from(items, (item) => item.id);
}

function loadPhotoTagItems() {
  const context = {};
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(promptTagsPath, "utf8"), context, { filename: promptTagsPath });
  const items = [];
  for (const category of context.__jsbImageControlPromptTags.categories) {
    for (const group of category.groups || []) {
      for (const tag of group.tags || []) {
        items.push({
          id: `${category.id}.${group.id}.${tag.id}`,
          group: "photo-workflow",
          category: category.label,
          categoryId: category.id,
          photoCategoryId: category.id,
          photoGroupId: group.id,
          title: tag.label,
          content: tag.prompt,
          tags: ["短语", group.label]
        });
      }
    }
  }
  return items;
}

const photoItems = [
  {
    id: "poster-main",
    group: "photo-workflow",
    photoCategoryId: "ecommerce",
    photoGroupId: "ec-main",
    title: "电商主图",
    desc: "商品海报与卖点图",
    content: "ecommerce main product poster",
    tags: ["商品主图"]
  },
  {
    id: "poster-legacy-category",
    group: "photo-workflow",
    categoryId: "ecommerce",
    photoGroupId: "ec-layout",
    title: "电商版式",
    desc: "主图布局",
    content: "product poster layout"
  },
  {
    id: "scene",
    group: "photo-workflow",
    photoCategoryId: "commercial-photo",
    photoGroupId: "cp-scene",
    title: "Scene background",
    desc: "Replace the background with a commercial scene",
    content: "background replacement and white background"
  },
  {
    id: "packaging",
    group: "photo-workflow",
    photoCategoryId: "redraw",
    photoGroupId: "ec-product-labels",
    title: "Packaging label",
    desc: "Preserve package text and layout",
    content: "package label text preservation"
  },
  {
    id: "reference",
    group: "photo-workflow",
    photoCategoryId: "redraw",
    photoGroupId: "rd-reference",
    title: "Reference style",
    desc: "Use the reference image for a style transformation",
    content: "reference image style adaptation"
  },
  {
    id: "portrait",
    group: "photo-workflow",
    photoCategoryId: "retouch",
    photoGroupId: "rt-skin",
    title: "Portrait retouch",
    desc: "Retouch a portrait with natural skin",
    content: "portrait skin retouch"
  },
  {
    id: "restore",
    group: "photo-workflow",
    photoCategoryId: "redraw",
    photoGroupId: "rd-restore",
    title: "Expand and restore quality",
    desc: "Expand the canvas and restore image quality",
    content: "outpainting restore quality make clear"
  },
  {
    id: "custom",
    group: "custom",
    title: "User custom prompt",
    content: "legacy user content"
  },
  {
    id: "legacy",
    title: "Legacy prompt",
    content: "old user item"
  }
];

test("publishes six stable goal scenarios and loads as a browser-style global", () => {
  const search = loadSearch();
  assert.ok(search, "the goal-search helper must be published");
  assert.equal(typeof search.matchesScenario, "function");
  assert.equal(typeof search.searchItems, "function");
  assert.deepEqual(Array.from(search.scenarios, (scenario) => scenario.id), [
    "product-poster",
    "background-scene",
    "packaging-text",
    "reference-style",
    "portrait-retouch",
    "expand-quality"
  ]);
  for (const scenario of search.scenarios) {
    assert.equal(typeof scenario.label, "string");
    assert.equal(typeof scenario.description, "string");
    assert.equal(typeof scenario.shortDescription, "string");
  }
});

test("maps every goal to its photo categories and groups", () => {
  const search = loadSearch();
  const expected = {
    "product-poster": [["ecommerce"], ["ec-main", "ec-product-main", "ec-product-delivery", "ec-layout"]],
    "background-scene": [["commercial-photo", "ecommerce"], ["cp-scene", "ec-material", "ec-product-scenes"]],
    "packaging-text": [["ecommerce", "redraw"], ["ec-product-labels", "ec-product-detail", "rd-layout"]],
    "reference-style": [["redraw", "commercial-photo"], ["rd-reference", "cp-scene"]],
    "portrait-retouch": [["retouch"], ["rt-skin", "rt-face", "rt-cloth", "rt-light", "rt-color", "rt-camera"]],
    "expand-quality": [["redraw", "retouch"], ["rd-restore", "rd-local", "rt-camera"]]
  };

  for (const scenario of search.scenarios) {
    assert.deepEqual([Array.from(scenario.categoryIds), Array.from(scenario.groupIds)], expected[scenario.id]);
  }
});

test("filters photo-workflow records using photo or legacy category IDs and group IDs", () => {
  const search = loadSearch();
  assert.equal(search.matchesScenario(photoItems[0], "product-poster"), true);
  assert.equal(search.matchesScenario(photoItems[1], "product-poster"), true);
  const categoryCustom = { ...photoItems[0], id: "poster-category-custom", photoGroupId: "" };
  assert.equal(search.matchesScenario(categoryCustom, "product-poster"), true);
  assert.deepEqual(ids(search.searchItems([categoryCustom, photoItems[2]], "", "product-poster")), ["poster-category-custom"]);
  assert.equal(search.matchesScenario(photoItems[2], "product-poster"), false);
  assert.equal(search.matchesScenario({ ...photoItems[0], group: "custom" }, "product-poster"), false);
  assert.equal(search.matchesScenario({ ...photoItems[0], photoGroupId: "unknown" }, "product-poster"), false);
  assert.equal(search.matchesScenario({ ...categoryCustom, photoCategoryId: "retouch" }, "product-poster"), false);
});

test("scenario filtering preserves custom and legacy rows in all mode", () => {
  const search = loadSearch();
  assert.deepEqual(ids(search.searchItems(photoItems, "", "product-poster")), ["poster-main", "poster-legacy-category"]);
  assert.deepEqual(ids(search.searchItems(photoItems, "", "all")), ids(photoItems));
  assert.deepEqual(ids(search.searchItems(photoItems, "", "")), ids(photoItems));
});

test("expands common Chinese goal aliases locally", () => {
  const search = loadSearch();
  const cases = [
    ["商品主图", "product-poster", "poster-main"],
    ["换背景", "background-scene", "scene"],
    ["包装文字别改", "packaging-text", "packaging"],
    ["参考图", "reference-style", "reference"],
    ["人像修图", "portrait-retouch", "portrait"],
    ["扩图", "expand-quality", "restore"]
  ];
  for (const [query, scenarioId, expectedId] of cases) {
    const result = ids(search.searchItems(photoItems, query, scenarioId));
    assert.equal(result[0], expectedId, query);
  }
});

test("keeps aliases relevant against the real photo prompt tag catalog", () => {
  const search = loadSearch();
  const items = loadPhotoTagItems();
  const posterResults = search.searchItems(items, "商品主图", "product-poster");
  const whiteBackgroundResults = search.searchItems(items, "白底图", "background-scene");

  assert.equal(posterResults.length, 52);
  assert.deepEqual(ids(posterResults.slice(0, 5)), [
    "ecommerce.ec-main.ec-main-hero-front",
    "ecommerce.ec-main.ec-main-hero-angle",
    "ecommerce.ec-main.ec-main-hero-shadow",
    "ecommerce.ec-main.ec-main-hero-white",
    "ecommerce.ec-main.ec-main-hero-gray"
  ]);
  assert.equal(whiteBackgroundResults.length, 3);
  assert.deepEqual(ids(whiteBackgroundResults), [
    "commercial-photo.cp-scene.cp-scene-studio-cyclorama",
    "commercial-photo.cp-scene.cp-scene-color-wall",
    "ecommerce.ec-material.ec-material-scene-neutral"
  ]);
});

test("ranks title and short-purpose matches above body-only matches", () => {
  const search = loadSearch();
  const bodyOnly = {
    ...photoItems[0],
    id: "body-only",
    title: "电商摄影技巧",
    desc: "通用摄影建议",
    content: "商品主图 poster delivery"
  };
  const titleHit = {
    ...photoItems[0],
    id: "title-hit",
    title: "商品主图海报",
    desc: "用于商品卖点图",
    content: "catalog composition"
  };
  assert.deepEqual(ids(search.searchItems([bodyOnly, titleHit], "商品主图", "product-poster")), ["title-hit", "body-only"]);
});

test("returns scenario-filtered empty queries in stable input order", () => {
  const search = loadSearch();
  const reordered = [photoItems[1], photoItems[0], photoItems[2], photoItems[8]];
  assert.deepEqual(ids(search.searchItems(reordered, "  ", "product-poster")), ["poster-legacy-category", "poster-main"]);
});

test("returns an empty array for invalid input and no matches", () => {
  const search = loadSearch();
  assert.deepEqual(Array.from(search.searchItems(null, "商品主图", "product-poster")), []);
  assert.deepEqual(Array.from(search.searchItems(photoItems, "不存在的词", "all")), []);
  assert.deepEqual(Array.from(search.searchItems(photoItems, "商品主图", "missing-scenario")), []);
});
