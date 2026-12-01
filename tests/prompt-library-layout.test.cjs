const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const canvasRoot = path.join(__dirname, "..", "renderer", "canvas");
const uiRedesign = fs.readFileSync(path.join(canvasRoot, "ui-redesign.css"), "utf8");
const visualV3 = fs.readFileSync(path.join(canvasRoot, "visual-v3.css"), "utf8");

function cssRule(stylesheet, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return stylesheet.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] || "";
}

test("prompt library filterbar scrolls with cards instead of sticking over them", () => {
  const contentRule = cssRule(uiRedesign, ".jsb-pl-content");
  assert.match(contentRule, /overflow-y:\s*auto\s*;/, "the content area must own scrolling");

  for (const [stylesheet, name] of [[uiRedesign, "ui-redesign.css"], [visualV3, "visual-v3.css"]]) {
    const filterbarRule = cssRule(stylesheet, ".jsb-pl-filterbar");
    assert.doesNotMatch(filterbarRule, /position:\s*sticky\s*;/, `${name} must not pin the filterbar over cards`);
  }
});
