"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
require("../renderer/canvas/nodeArrangePolicy.js");

const { plan } = globalThis.__jsbNodeArrangePolicy;
const node = (id, x, y, width = 100, height = 60, label = id) => ({
  id,
  position: { x, y },
  width,
  height,
  label,
});

test("row arranges mixed-size nodes into a single horizontal line with obstacle avoidance", () => {
  const nodes = [
    node("a", 200, 120, 80, 50),
    node("b", 40, 20, 120, 90),
    node("c", 100, 260, 60, 40),
    node("blocker", 220, 30, 100, 80),
  ];
  const result = plan({
    nodes,
    selectedIds: ["a", "b", "c"],
    action: "row",
    gap: 16,
  });
  assert.equal(result.ok, true);
  assert.equal(result.columns, 3);
  assert.equal(result.rows, 1);
  // Origin is (40, 20); compact order is b (y=20), a (y=120), c (y=260).
  // Without blocker: b@40 (w120), a@176 (w80 -> right 256, overlaps blocker@220..320), c@272.
  // Blocker shifts the whole row right past 320 + 16.
  assert.ok(result.shift > 0);
  const byId = new Map(result.positions.map((p) => [p.id, p]));
  assert.equal(byId.get("a").y, 20);
  assert.equal(byId.get("b").y, 20);
  assert.equal(byId.get("c").y, 20);
  assert.equal(byId.get("a").x, byId.get("b").x + 120 + 16);
  assert.equal(byId.get("c").x, byId.get("a").x + 80 + 16);
  // Ensure zero overlap with blocker
  for (const pos of result.positions) {
    const n = nodes.find((entry) => entry.id === pos.id);
    const overlapsX = pos.x < 320 && pos.x + n.width > 220;
    const overlapsY = pos.y < 110 && pos.y + n.height > 30;
    assert.equal(overlapsX && overlapsY, false);
  }
});

test("column arranges nodes vertically using natural name order when requested", () => {
  const nodes = [
    node("n10", 300, 0, 100, 40, "SKU-10"),
    node("n2", 50, 200, 140, 60, "SKU-2"),
    node("n1", 120, 80, 90, 50, "SKU-1"),
  ];
  const result = plan({
    nodes,
    selectedIds: ["n10", "n2", "n1"],
    action: "column",
    order: "name",
    gap: 20,
    avoid: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.columns, 1);
  assert.equal(result.rows, 3);
  assert.equal(result.shift, 0);
  const byId = new Map(result.positions.map((p) => [p.id, p]));
  assert.deepEqual(byId.get("n1"), { id: "n1", x: 50, y: 0 });
  assert.deepEqual(byId.get("n2"), { id: "n2", x: 50, y: 70 });
  assert.deepEqual(byId.get("n10"), { id: "n10", x: 50, y: 150 });
});

test("row and column reject invalid gaps and orders cleanly", () => {
  const nodes = [node("a", 0, 0), node("b", 120, 0)];
  for (const action of ["row", "column"]) {
    assert.equal(plan({ nodes, selectedIds: ["a", "b"], action, gap: -1 }).ok, false);
    assert.equal(plan({ nodes, selectedIds: ["a", "b"], action, gap: 513 }).ok, false);
    assert.equal(plan({ nodes, selectedIds: ["a", "b"], action, gap: 1.5 }).ok, false);
    assert.equal(plan({ nodes, selectedIds: ["a", "b"], action, order: "random" }).ok, false);
    assert.equal(plan({ nodes, selectedIds: ["a"], action }).ok, false);
  }
});
