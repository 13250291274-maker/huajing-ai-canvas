const test = require("node:test");
const assert = require("node:assert/strict");
require("../renderer/canvas/nodeArrangePolicy.js");
const { plan, snap } = globalThis.__jsbNodeArrangePolicy;
const node = (id, x, y, width = 100, height = 60) => ({ id, position: { x, y }, width, height, label: id });
const grid = (nodes, options) => plan({
  nodes, action: "grid", order: "addition", selectedIds: nodes.map(n => n.id), ...options
});

test("mixed grid uses the widest column and tallest row, preserving the selection origin and sizes", () => {
  const nodes = [node("a", 140, 30, 50, 110), node("b", -42, 100),
    node("c", 700, -20, 200, 90), node("d", 400, 500, 75, 20)];
  const before = structuredClone(nodes);
  const result = grid(nodes, { columns: 2, gap: 8 });
  assert.equal(result.rows, 2);
  assert.deepEqual(result.positions, [
    { id: "a", x: -42, y: -20 }, { id: "b", x: 166, y: -20 },
    { id: "c", x: -42, y: 98 }, { id: "d", x: 166, y: 98 }
  ]);
  assert.deepEqual(nodes, before);
});

test("grid sorts numeric labels separately from reading and insertion order", () => {
  const nodes = [node("图10", 0, 200), node("图2", 150, 200), node("图30", 150, 0)];
  const order = key => grid(nodes, { columns: 1, order: key }).positions.sort((a,b) => a.y-b.y).map(p => p.id);
  assert.deepEqual(order("name"), ["图2", "图10", "图30"]);
  assert.deepEqual(order("compact"), ["图30", "图10", "图2"]);
  assert.deepEqual(order("addition"), ["图10", "图2", "图30"]);
});

test("automatic column count avoids overlap for a 500-node board", () => {
  const nodes = Array.from({length:500}, (_, i) => node(String(i), i, -i, 50 + i%27, 60 + i%47));
  const { positions, columns, rows } = grid(nodes, { gap: 0 });
  assert.ok(columns > 1 && rows > 1 && columns * rows >= nodes.length);
  for (let i = 0; i < positions.length; i++) {
    const a = positions[i];
    if (i >= columns) {
      const above = positions[i - columns];
      assert.equal(a.x, above.x);
      assert.ok(a.y >= above.y + nodes[i - columns].height);
    }
    if (i % columns) assert.ok(a.x >= positions[i-1].x + nodes[i-1].width);
  }
});

test("zero-gap obstacle avoidance jumps across large coordinates and never moves unselected items", () => {
  const nodes = [node("a",0,0),node("b",200,0),node("wide",0,0,1e9),node("right",1e9+70,0),
    node("separate",1e9+500,0),node("below",0,60,2e9)];
  const opts = { gap: 0, columns: 2, selectedIds: ["a","b"] };
  const result = grid(nodes, opts);
  assert.equal(result.shift, 1e9 + 170);
  assert.deepEqual(result.positions.map(p=>p.id), ["a","b"]);
  assert.equal(grid(nodes, { ...opts, avoid:false }).shift, 0);
  assert.equal(grid(nodes, { ...opts, action:"compact" }).positions[0].x, result.shift);
});

test("grid rejects stale selections, duplicate nodes and invalid layout inputs", () => {
  const nodes = [node("a",0,0),node("b",10,10)];
  for (const opts of [{columns:0},{columns:3},{columns:1.2},{gap:-1},{gap:513},{gap:NaN},{order:"bad"},
    {selectedIds:["a","gone"]},{selectedIds:["a"]}]) assert.equal(grid(nodes, opts).ok,false);
  assert.equal(grid([nodes[0],nodes[0]]).ok,false);
  assert.equal(grid([nodes[0],node("z",0,0,0)]).ok,false);
});

test("both centering actions preserve the untouched axis for mixed-size nodes", () => {
  const nodes = [node("a",0,20),node("b",200,200,50,30)];
  assert.deepEqual(grid(nodes,{action:"center-x"}).positions,[{id:"a",x:75,y:20},{id:"b",x:100,y:200}]);
  assert.deepEqual(grid(nodes,{action:"center-y"}).positions,[{id:"a",x:0,y:95},{id:"b",x:200,y:110}]);
});

test("snapping uses a six-screen-pixel radius at multiple zoom levels", () => {
  const moving = [node("a",0,0)];
  for (const zoom of [.15,.5,1,2]) {
    const tolerance = 6/zoom;
    const target = node("b",100+tolerance,400);
    assert.equal(snap(moving,[target],zoom).x.line,100+tolerance);
    assert.equal(snap(moving,[node("b",101+tolerance,400)],zoom).x,null);
  }
  assert.equal(snap(moving,[],0),null);
});

test("group alignment uses a shared bounding box, nearest candidates and independent axes", () => {
  const items = [node("a",0,0),node("b",120,80)];
  const targets = [node("x",225,500),node("near",218,500),node("y",500,22,20,100)];
  const result = snap(items,targets,1);
  assert.deepEqual(result.x,{delta:-2,line:218});
  assert.deepEqual(result.y,{delta:2,line:72});
  assert.deepEqual(snap(items,[],1),{x:null,y:null});
});
