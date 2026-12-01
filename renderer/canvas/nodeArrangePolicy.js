(() => {
  "use strict";

  const DEFAULT_GAP = 32;
  const COMPACT_ACTIONS = new Set(["compact", "name", "addition", "random"]);
  const ACTIONS = new Set([
    ...COMPACT_ACTIONS,
    "align-left",
    "align-right",
    "align-top",
    "align-bottom",
    "stack",
    "distribute-horizontal",
    "distribute-vertical",
  ]);

  function fail(reason) {
    return { ok: false, reason };
  }

  function normalizeNode(node, index) {
    if (!node || typeof node !== "object" || node.id == null || String(node.id).trim() === "") {
      return null;
    }
    const x = Number(node.position?.x);
    const y = Number(node.position?.y);
    const width = Number(node.width);
    const height = Number(node.height);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return null;
    }
    return {
      id: String(node.id),
      kind: typeof node.kind === "string" ? node.kind : "",
      position: { x, y },
      width,
      height,
      label: node.label == null ? "" : String(node.label),
      graphOrder: Number.isFinite(Number(node.graphOrder)) ? Number(node.graphOrder) : index,
    };
  }

  function bounds(nodes) {
    return nodes.reduce(
      (result, node) => ({
        left: Math.min(result.left, node.position.x),
        top: Math.min(result.top, node.position.y),
        right: Math.max(result.right, node.position.x + node.width),
        bottom: Math.max(result.bottom, node.position.y + node.height),
      }),
      { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
    );
  }

  function orderByGraph(nodes) {
    return nodes.slice().sort((left, right) => left.graphOrder - right.graphOrder);
  }

  function compactOrder(nodes) {
    return nodes
      .slice()
      .sort(
        (left, right) =>
          left.position.y - right.position.y ||
          left.position.x - right.position.x ||
          left.graphOrder - right.graphOrder,
      );
  }

  function orderedForAction(nodes, action) {
    if (action === "name") {
      return nodes
        .slice()
        .sort(
          (left, right) =>
            left.label.localeCompare(right.label, "zh-CN", { numeric: true, sensitivity: "base" }) ||
            left.graphOrder - right.graphOrder,
        );
    }
    if (action === "addition") return orderByGraph(nodes);
    if (action === "random") {
      const shuffled = nodes.slice();
      for (let index = shuffled.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
      }
      return shuffled;
    }
    return compactOrder(nodes);
  }

  function packRows(nodes, selectedBounds, gap) {
    const startX = selectedBounds.left;
    const startY = selectedBounds.top;
    const maxNodeWidth = Math.max(...nodes.map((node) => node.width));
    const rowLimit = Math.max(selectedBounds.right - selectedBounds.left, maxNodeWidth);
    const positions = new Map();
    let x = startX;
    let y = startY;
    let rowWidth = 0;
    let rowHeight = 0;

    for (const node of nodes) {
      const nextWidth = rowWidth === 0 ? node.width : rowWidth + gap + node.width;
      if (rowWidth > 0 && nextWidth > rowLimit) {
        x = startX;
        y += rowHeight + gap;
        rowWidth = 0;
        rowHeight = 0;
      }
      if (rowWidth > 0) x += gap;
      positions.set(node.id, { x, y });
      x += node.width;
      rowWidth = rowWidth === 0 ? node.width : rowWidth + gap + node.width;
      rowHeight = Math.max(rowHeight, node.height);
    }
    return positions;
  }

  function overlaps(left, right) {
    return (
      left.x < right.position.x + right.width &&
      left.x + left.width > right.position.x &&
      left.y < right.position.y + right.height &&
      left.y + left.height > right.position.y
    );
  }

  function avoidUnselected(nodes, selectedIds, packedPositions, selectedBounds, gap) {
    const obstacles = nodes.filter((node) => !selectedIds.has(node.id));
    if (!obstacles.length) return packedPositions;

    const rightmostObstacle = Math.max(...obstacles.map((node) => node.position.x + node.width));
    const step = gap;
    const maxShift = Math.max(0, rightmostObstacle - selectedBounds.left + step);
    let shift = 0;

    function collides(candidateShift) {
      for (const node of nodes) {
        if (!selectedIds.has(node.id)) continue;
        const position = packedPositions.get(node.id);
        const candidate = {
          x: position.x + candidateShift,
          y: position.y,
          width: node.width,
          height: node.height,
        };
        if (obstacles.some((obstacle) => overlaps(candidate, obstacle))) return true;
      }
      return false;
    }

    while (shift <= maxShift && collides(shift)) shift += step;
    if (collides(shift)) return null;

    if (shift === 0) return packedPositions;
    return new Map(
      [...packedPositions].map(([id, position]) => [id, { x: position.x + shift, y: position.y }]),
    );
  }

  function align(nodes, action, selectedBounds) {
    return new Map(
      nodes.map((node) => {
        let x = node.position.x;
        let y = node.position.y;
        if (action === "align-left") x = selectedBounds.left;
        if (action === "align-right") x = selectedBounds.right - node.width;
        if (action === "align-top") y = selectedBounds.top;
        if (action === "align-bottom") y = selectedBounds.bottom - node.height;
        if (action === "stack") {
          x = selectedBounds.left;
          y = selectedBounds.top;
        }
        return [node.id, { x, y }];
      }),
    );
  }

  function distribute(nodes, axis) {
    const sizeKey = axis === "x" ? "width" : "height";
    const ordered = nodes
      .slice()
      .sort(
        (left, right) =>
          left.position[axis] - right.position[axis] || left.graphOrder - right.graphOrder,
      );
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    const intermediateSize = ordered
      .slice(1, -1)
      .reduce((total, node) => total + node[sizeKey], 0);
    const freeSpace =
      last.position[axis] - (first.position[axis] + first[sizeKey]) - intermediateSize;
    const gap = freeSpace / (ordered.length - 1);
    let cursor = first.position[axis] + first[sizeKey] + gap;
    const positions = new Map();

    for (let index = 0; index < ordered.length; index += 1) {
      const node = ordered[index];
      if (index === 0 || index === ordered.length - 1) {
        positions.set(node.id, { ...node.position });
        continue;
      }
      const position = { ...node.position, [axis]: cursor };
      positions.set(node.id, position);
      cursor += node[sizeKey] + gap;
    }
    return positions;
  }

  function plan(input) {
    if (!input || !Array.isArray(input.nodes) || !Array.isArray(input.selectedIds)) {
      return fail("节点数据不完整");
    }
    const nodes = [];
    const nodeById = new Map();
    for (let index = 0; index < input.nodes.length; index += 1) {
      const node = normalizeNode(input.nodes[index], index);
      if (!node) return fail("节点位置或尺寸无效");
      if (nodeById.has(node.id)) return fail("节点标识重复");
      nodeById.set(node.id, node);
      nodes.push(node);
    }

    const selectedIds = new Set(input.selectedIds.map((id) => (id == null ? "" : String(id))).filter(Boolean));
    if (selectedIds.size < 2) return fail("请至少选择两个节点");
    const selected = [...selectedIds].map((id) => nodeById.get(id));
    if (selected.some((node) => !node)) return fail("所选节点已不存在");
    if (!ACTIONS.has(input.action)) return fail("排列方式无效");
    if (
      (input.action === "distribute-horizontal" || input.action === "distribute-vertical") &&
      selected.length < 3
    ) {
      return fail("至少选择三个节点才能分布");
    }

    const gap =
      Number.isFinite(Number(input.gap)) && Number(input.gap) > 0
        ? Number(input.gap)
        : DEFAULT_GAP;
    const selectedBounds = bounds(selected);
    let positions;

    if (COMPACT_ACTIONS.has(input.action)) {
      const ordered = orderedForAction(selected, input.action);
      positions = packRows(ordered, selectedBounds, gap);
      positions = avoidUnselected(nodes, selectedIds, positions, selectedBounds, gap);
      if (!positions) return fail("无法避开未选中的节点");
    } else if (input.action === "distribute-horizontal") {
      positions = distribute(selected, "x");
    } else if (input.action === "distribute-vertical") {
      positions = distribute(selected, "y");
    } else {
      positions = align(selected, input.action, selectedBounds);
    }

    return {
      ok: true,
      positions: orderByGraph(selected).map((node) => {
        const position = positions.get(node.id);
        return { id: node.id, x: position.x, y: position.y };
      }),
    };
  }

  globalThis.__jsbNodeArrangePolicy = { plan };
})();
