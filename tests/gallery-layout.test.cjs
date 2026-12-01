const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const canvasRoot = path.join(__dirname, "..", "renderer", "canvas");
const resultTools = fs.readFileSync(path.join(canvasRoot, "resultTools.js"), "utf8");
const theme = fs.readFileSync(path.join(canvasRoot, "theme-v2.css"), "utf8");
const visualV3 = fs.readFileSync(path.join(canvasRoot, "visual-v3.css"), "utf8");
const workspaceRedesign = fs.readFileSync(path.join(canvasRoot, "workspace-redesign.css"), "utf8");
const lazyLoader = fs.readFileSync(path.join(canvasRoot, "lazyLoader.js"), "utf8");
const html = fs.readFileSync(path.join(canvasRoot, "index.html"), "utf8");

function cssRule(stylesheet, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return stylesheet.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] || "";
}

test("gallery opens in grid mode and switches grid and stage visibility for the viewer", () => {
  assert.match(resultTools, /let galleryIndex = -1;/);
  assert.match(resultTools, /function openGallery\(\) \{[\s\S]*?galleryIndex = -1;[\s\S]*?renderGallery\(\);/);
  assert.match(resultTools, /if \(galleryIndex < 0\) \{[\s\S]*?galleryGrid\.hidden = false;[\s\S]*?galleryStage\.hidden = true;/);
  assert.match(resultTools, /galleryGrid\.hidden = true;\s*galleryStage\.hidden = false;/);
});

test("structural gallery CSS hides each view when its hidden attribute is present", () => {
  for (const selector of [".jsb-gallery__grid[hidden]", ".jsb-gallery__stage[hidden]"]) {
    const rule = cssRule(theme, selector);
    assert.ok(rule, `missing structural rule for ${selector}`);
    assert.match(rule, /display:\s*none\s*!important\s*;/);
  }
});

test("gallery theme loads immediately before the renderer and defines the structural visibility rules", () => {
  const themeLink = html.indexOf('<link rel="stylesheet" href="./theme-v2.css">');
  const galleryScript = html.indexOf('<script src="./resultTools.js"></script>');
  assert.ok(themeLink >= 0, "theme-v2.css must be linked in the canvas document");
  assert.ok(galleryScript > themeLink, "theme-v2.css must load before resultTools.js");
  assert.match(lazyLoader, /const DEFERRED_STYLES = \[[^\]]*"\.\/visual-v3\.css"/s);
});

test("thumbnail cards use a responsive 4:5 whole-image viewport with captions below", () => {
  const gridRule = cssRule(theme, ".jsb-gallery__grid");
  const imageRule = cssRule(theme, ".jsb-gallery__item img");
  const captionRule = cssRule(theme, ".jsb-gallery__caption");

  assert.match(gridRule, /grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(190px,\s*1fr\)\)/);
  assert.match(gridRule, /gap:\s*14px\s*;/);
  assert.match(imageRule, /aspect-ratio:\s*4\s*\/\s*5\s*;/);
  assert.match(imageRule, /object-fit:\s*contain\s*;/);
  assert.doesNotMatch(captionRule, /position:\s*absolute/);

  const width = Number(resultTools.match(/const GALLERY_THUMB_WIDTH = (\d+);/)?.[1]);
  const height = Number(resultTools.match(/const GALLERY_THUMB_HEIGHT = (\d+);/)?.[1]);
  assert.ok(width > 0 && height > 0, "thumbnail placeholders must have explicit dimensions");
  assert.equal(width / height, 4 / 5, "thumbnail placeholders must reserve the same 4:5 ratio");
  assert.match(resultTools, /image\.width = GALLERY_THUMB_WIDTH;\s*image\.height = GALLERY_THUMB_HEIGHT;/);
});

test("deferred visual theme preserves the approved gallery gap and side gutters", () => {
  const structuralGrid = cssRule(theme, ".jsb-gallery__grid");
  const deferredGrid = cssRule(visualV3, ".jsb-gallery__grid");

  assert.match(structuralGrid, /gap:\s*14px\s*;/);
  assert.match(structuralGrid, /padding:\s*14px\s+16px\s*;/);
  assert.match(deferredGrid, /gap:\s*14px\s*!important\s*;/);
  assert.match(deferredGrid, /padding:\s*14px\s+16px\s*!important\s*;/);
});

test("results workspace redesign loads after deferred themes and keeps images whole in 4:3 cards", () => {
  assert.match(html, /href="\.\/workspace-redesign\.css"/);
  assert.match(lazyLoader, /"huajing-panels-theme\.css", "workspace-redesign\.css"/);
  const gridRule = cssRule(workspaceRedesign, ".hj-gallery__items");
  const mediaRule = workspaceRedesign.match(/#jsb-workbench \.hj-gallery__image-frame\s*\{([^}]*)\}/)?.[1] || "";
  const imageRule = workspaceRedesign.match(/#jsb-workbench \.hj-gallery__thumbnail\s*\{([^}]*)\}/)?.[1] || "";
  assert.match(gridRule, /grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(224px,\s*1fr\)\)/);
  assert.match(mediaRule, /aspect-ratio:\s*4\s*\/\s*3\s*;/);
  assert.match(imageRule, /object-fit:\s*contain\s*;/);
  assert.match(workspaceRedesign, /@media\s*\(max-width:\s*760px\)/);
  assert.match(workspaceRedesign, /@media\s*\(max-width:\s*480px\)[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(workspaceRedesign, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.wb-nav-list\s*\{\s*display:\s*flex/s);
  assert.match(workspaceRedesign, /data-sidebar-collapsed="true"/);
});
