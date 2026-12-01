const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../renderer/canvas/contentScript.js"), "utf8");
const start = source.indexOf("function countComposerAttachments() {");
assert.notEqual(start, -1, "countComposerAttachments should exist");
const openingBrace = source.indexOf("{", start);
let depth = 0;
let end = -1;
for (let index = openingBrace; index < source.length; index += 1) {
  if (source[index] === "{") depth += 1;
  if (source[index] === "}") {
    depth -= 1;
    if (depth === 0) {
      end = index + 1;
      break;
    }
  }
}
assert.notEqual(end, -1, "countComposerAttachments should have a balanced body");
const context = {
  CURRENT_PROVIDER: "chatopens",
  findComposerRegion: () => null
};
const countComposerAttachments = vm.runInNewContext(`(${source.slice(start, end)})`, context);

function makeElement(tagName, { className = "", role = null, parentElement = null } = {}) {
  return {
    tagName,
    className,
    role,
    parentElement,
    matches(selector) {
      const tag = selector.match(/^[a-z][\w-]*/i)?.[0];
      if (tag && this.tagName !== tag.toLowerCase()) return false;

      for (const [, classToken] of selector.matchAll(/\.([\w-]+)/g)) {
        if (!this.className.split(/\s+/).includes(classToken)) return false;
      }

      for (const [, attribute, operator, value, insensitive] of selector.matchAll(/\[([\w-]+)(\*=|\^=|=)"([^"]+)"(\s+i)?\]/g)) {
        const actual = attribute === "class" ? this.className : this[attribute];
        if (actual == null) return false;
        const left = insensitive ? String(actual).toLowerCase() : String(actual);
        const right = insensitive ? value.toLowerCase() : value;
        if (operator === "=" ? left !== right : operator === "^=" ? !left.startsWith(right) : !left.includes(right)) return false;
      }

      return true;
    },
    closest(selector) {
      for (let element = this; element; element = element.parentElement) {
        if (element.matches(selector)) return element;
      }
      return null;
    }
  };
}

function makeAttachmentFixture({ includeStandalonePreview = false } = {}) {
  const elements = [];
  for (let index = 0; index < 4; index += 1) {
    const surface = makeElement("div", { className: "composer-attachment-surface", role: "button" });
    elements.push(surface);
    elements.push(makeElement("span", { className: "composer-attachment-surface", parentElement: surface }));
    elements.push(makeElement("span", { className: "composer-attachment-surface", parentElement: surface }));
    elements.push(makeElement("button", { className: "flex composer-attachment-remove", parentElement: surface }));
  }
  if (includeStandalonePreview) {
    elements.push(makeElement("div", { className: "attachment-preview" }));
  }

  return {
    querySelectorAll(selector) {
      const selectors = selector.split(",").map((item) => item.trim());
      return elements.filter((element) => selectors.some((item) => element.matches(item)));
    }
  };
}

function countAttachments(provider, fixture) {
  context.CURRENT_PROVIDER = provider;
  context.findComposerRegion = () => fixture;
  return countComposerAttachments();
}

test("ChatOpens counts attachment preview roots instead of nested attachment surfaces", () => {
  assert.equal(countAttachments("chatopens", makeAttachmentFixture()), 4);
});

test("ChatOpens still counts a standalone generic attachment preview", () => {
  assert.equal(countAttachments("chatopens", makeAttachmentFixture({ includeStandalonePreview: true })), 5);
});

test("other providers retain the original attachment match count", () => {
  assert.equal(countAttachments("chatgpt", makeAttachmentFixture()), 16);
});
