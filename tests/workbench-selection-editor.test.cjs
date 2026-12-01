const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/ui/selectionEditor.mjs");

class Element {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.listeners = new Map();
    this.attributes = new Map();
    this.style = {};
    this.dataset = {};
    this.value = "";
    this.disabled = false;
    this.textContent = "";
  }
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); if (name.startsWith("data-")) this.dataset[name.slice(5)] = String(value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(type, callback) { const list = this.listeners.get(type) || []; list.push(callback); this.listeners.set(type, list); }
  dispatchEvent(event) { event.target ||= this; for (const callback of this.listeners.get(event.type) || []) callback(event); }
  click() { this.dispatchEvent({ type: "click", target: this }); }
}

class Document {
  createElement(tagName) { return new Element(tagName); }
}

function descendants(root) {
  return (root.children || []).flatMap((child) => [child, ...descendants(child)]);
}

async function createEditor({ width = 4, height = 4 } = {}) {
  const { createSelectionEditor } = await import(pathToFileURL(modulePath));
  const { SelectionMask } = await import(pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/selectionMask.mjs")));
  const document = new Document();
  const maskChanges = [];
  const editor = createSelectionEditor({
    document,
    sourceUrl: "blob:source",
    width,
    height,
    mask: new SelectionMask(width, height),
    getBoundingClientRect: () => ({ left: 10, top: 20, width: width * 10, height: height * 10 }),
    encodeMask: async (alpha) => new Blob([alpha], { type: "image/png" }),
    createObjectURL: (() => { let id = 0; return () => `blob:mask-${++id}`; })(),
    revokeObjectURL: () => {},
    onMaskChange: (alpha) => maskChanges.push(alpha)
  });
  return { editor, maskChanges };
}

test("rectangle tool maps preview coordinates to exact source pixels", async () => {
  const { editor, maskChanges } = await createEditor();
  const rectangle = descendants(editor.root).find((child) => child.getAttribute?.("data-selection-tool") === "rectangle");
  rectangle.click();
  const surface = editor.surface;
  surface.dispatchEvent({ type: "pointerdown", button: 0, clientX: 21, clientY: 31, pointerId: 1 });
  surface.dispatchEvent({ type: "pointerup", button: 0, clientX: 39, clientY: 49, pointerId: 1 });

  const expected = new Uint8Array(16);
  expected[5] = expected[6] = expected[9] = expected[10] = 255;
  assert.deepEqual([...editor.toAlphaMask()], [...expected]);
  assert.equal(maskChanges.length, 1);
});

test("brush strokes are a single undo step and erasing restores unselected pixels", async () => {
  const { editor } = await createEditor();
  const surface = editor.surface;
  surface.dispatchEvent({ type: "pointerdown", button: 0, clientX: 15, clientY: 25, pointerId: 2 });
  surface.dispatchEvent({ type: "pointermove", button: 0, clientX: 25, clientY: 25, pointerId: 2 });
  surface.dispatchEvent({ type: "pointerup", button: 0, clientX: 25, clientY: 25, pointerId: 2 });
  const afterStroke = editor.toAlphaMask();
  assert.ok(afterStroke.some((value) => value > 0));

  const undo = descendants(editor.root).find((child) => child.getAttribute?.("data-selection-action") === "undo");
  undo.click();
  assert.deepEqual([...editor.toAlphaMask()], Array(16).fill(0));
  const redo = descendants(editor.root).find((child) => child.getAttribute?.("data-selection-action") === "redo");
  redo.click();
  assert.deepEqual([...editor.toAlphaMask()], [...afterStroke]);

  const eraser = descendants(editor.root).find((child) => child.getAttribute?.("data-selection-tool") === "eraser");
  eraser.click();
  surface.dispatchEvent({ type: "pointerdown", button: 0, clientX: 15, clientY: 25, pointerId: 3 });
  surface.dispatchEvent({ type: "pointerup", button: 0, clientX: 15, clientY: 25, pointerId: 3 });
  assert.ok(editor.toAlphaMask().some((value) => value < 255));
  editor.dispose();
});

