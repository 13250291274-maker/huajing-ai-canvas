# 画布框选与节点排列 Implementation Plan

> **For agentic workers:** Implement the approved design in `docs/superpowers/specs/2026-10-28-canvas-selection-arrange-design.md`. Preserve the current behavior outside the selected-node operations.

**Goal:** Add Shift-additive box selection and PureRef-style arrange, align, stack, and distribute operations for selected canvas nodes.

**Architecture:** Keep geometry calculations in a small plain-JavaScript policy module. Add a canvas context menu that reads the React Flow selection and dimensions, then calls a narrow bridge in the existing app bundle to persist all selected position changes in one project mutation. The provided source contains the built React Flow app bundle, not its unbundled component source, so bundle edits must use exact, fail-fast anchors and be reviewed carefully.

**Tech Stack:** Electron desktop canvas, React Flow bundled in `renderer/canvas/assets/index-DW_kZ87Q.js`, plain JavaScript content scripts, IndexedDB-backed canvas state.

## Global Constraints

- Normal box selection replaces the current selection; Shift box selection adds nodes and preserves existing selections.
- Arrange actions affect only selected nodes; unselected nodes stay fixed.
- All operations preserve node content and size, existing edges, and assets.
- Compact packing moves to the right when the selected block would overlap unselected nodes.
- Do not add size normalization, file-path sorting, or unrelated canvas changes.
- This source directory has no Git metadata; do not create a repository or claim a commit.

---

## Files and responsibilities

- Create `renderer/canvas/nodeArrangePolicy.js`: stable ordering, packing, alignment, stacking, and distribution calculations. Return positions only.
- Create `renderer/canvas/nodeArrangeCanvas.js`: selection-aware right-click menu, canvas snapshot collection, and action dispatch.
- Create `renderer/canvas/nodeArrangeCanvas.css`: menu appearance and submenu behavior.
- Modify `renderer/canvas/index.html`: load the policy, canvas menu script, and stylesheet in the existing canvas bundle.
- Modify `renderer/canvas/assets/index-DW_kZ87Q.js`: explicitly configure Shift box selection, add one batched `moveNodes` state action, and expose a narrow `__jsbCanvasArrangeBridge` for snapshots and position updates.

## Implementation steps

### Task 1: Add the position-only layout policy

**Files:**
- Create: `renderer/canvas/nodeArrangePolicy.js`

- [ ] Expose `globalThis.__jsbNodeArrangePolicy` with `plan({ nodes, selectedIds, action, gap })`.
- [ ] Normalize input to nodes with `id`, `kind`, `position`, `width`, `height`, `label`, and `graphOrder`; reject missing IDs, invalid positions, nonpositive dimensions, and fewer than two selected nodes by returning `{ ok: false, reason }`.
- [ ] Implement actions `compact`, `name`, `addition`, `random`, `align-left`, `align-right`, `align-top`, `align-bottom`, `stack`, `distribute-horizontal`, and `distribute-vertical`; return `{ ok: true, positions: [{ id, x, y }] }` without modifying inputs.
- [ ] For compact/name/addition/random, place size-preserving rectangles in rows with a 32 flow-unit gap. Compact order is top-to-bottom then left-to-right; name ties use graph order; addition uses graph order; random uses Fisher-Yates.
- [ ] For compact-family actions, start at the selected bounds’ top-left and scan right in 32-unit increments until the whole packed block avoids every unselected rectangle.
- [ ] Align actions preserve dimensions and align the corresponding edges. Stack uses graph order at the selected bounds’ top-left. Distribution preserves the first and last positions along the requested axis, spaces intervening nodes evenly, and requires at least three nodes.

### Task 2: Add a single-mutation app bridge and Shift additive selection

**Files:**
- Modify: `renderer/canvas/assets/index-DW_kZ87Q.js`

- [ ] Add `selectionKeyCode:"Shift"` to the existing React Flow props while leaving `selectionOnDrag` and pan behavior unchanged.
- [ ] Add a `moveNodes(positions)` store action beside `moveNode`. It must call the existing project mutation helper once and map only matching nodes to new `{ x, y }` positions.
- [ ] Expose `globalThis.__jsbCanvasArrangeBridge` from the canvas component with `getSnapshot()` returning the current graph nodes and `selectedNodeIds`, and `moveNodes(positions)` calling the store action. Do not expose the database or unrelated store methods.
- [ ] Keep selection state connected to the existing `onNodesChange`/`setSelected` path so an arrange operation does not clear the current selection.
- [ ] Make each bundle edit against a unique exact source substring; abort the patch if an anchor is missing or already patched. Preserve all unrelated minified content.

### Task 3: Add the selected-node context menu

**Files:**
- Create: `renderer/canvas/nodeArrangeCanvas.js`
- Create: `renderer/canvas/nodeArrangeCanvas.css`
- Modify: `renderer/canvas/index.html`

- [ ] Load the policy before the menu script and include the menu stylesheet with the canvas styles.
- [ ] Wait for the app bridge without polling indefinitely; reconnect when the canvas remounts.
- [ ] On right-click in the canvas, show the “排列” menu only when at least two nodes are selected. Keep existing context-menu behavior for all other cases.
- [ ] Add the approved submenus: 排列 (紧凑排布、按名称、按加入顺序、随机排列), 对齐 (左、右、上、下、堆叠), and 分布 (水平、垂直). Disable distribution when fewer than three nodes are selected.
- [ ] Build layout inputs from current graph-node metadata plus rendered selected-node `offsetWidth`/`offsetHeight`; take unselected-node bounds from rendered node elements so compact packing can avoid collisions.
- [ ] Apply returned positions once through the bridge. On failure, leave the graph unchanged and show a concise canvas toast. Keep selected IDs selected after success.
- [ ] Close the menu on Escape, outside click, or action completion; prevent the native browser context menu only when the custom menu is shown.

### Task 4: Review and package scope

**Files:**
- Review: all five files listed above.

- [ ] Inspect the diff and the edited bundle anchors. Confirm no API submission, task execution, asset mutation, node resizing, or movement of unselected nodes was added.
- [ ] Confirm the canvas HTML references the new modules and the runtime bridge exposes only the two documented methods.
- [ ] Do not install or package the app as part of this plan; the user asked to add the canvas behavior, not replace the installed app.

## Self-review

- Shift-additive selection maps to Task 2.
- Every approved menu command maps to Tasks 1 and 3.
- Selected-only behavior, size/content preservation, and unselected-node avoidance map to Tasks 1–3.
- Bundle anchor failure behavior and narrow persistence bridge are specified in Task 2.
- No test files or test commands are included because this request did not ask for automated testing.
