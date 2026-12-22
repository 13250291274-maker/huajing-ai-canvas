(() => {
  "use strict";

  const CANVAS_SELECTOR = ".react-flow";
  const MENU_WIDTH = 172;
  const SUBMENU_WIDTH = 176;
  const SUBMENU_MAX_HEIGHT = 250;
  const COMPACT_ACTIONS = new Set(["grid", "row", "column", "compact", "name", "addition", "random"]);
  const boundCanvases = new WeakSet();
  let currentMenu = null;

  const SNAP_KEY = "huajing.canvas.snap.v1";
  const GRID_PREFS_KEY = "huajing.canvas.gridPrefs.v1";
  const MAX_UNDO_STEPS = 20;
  let snapEnabled = false;
  try { snapEnabled = localStorage.getItem(SNAP_KEY) === "1"; } catch {}
  let sessionGridPrefs = { gap: 32, order: "compact", avoid: true };
  let bypass = false;
  let guides = null;
  let dragging = false;
  let undoStack = [];
  let writing = false;

  function readGridPrefs() {
    try {
      const raw = localStorage.getItem(GRID_PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const gap = Number.isInteger(parsed?.gap) && parsed.gap >= 0 && parsed.gap <= 512 ? parsed.gap : 32;
        const order = ["compact", "name", "addition"].includes(parsed?.order) ? parsed.order : "compact";
        const avoid = typeof parsed?.avoid === "boolean" ? parsed.avoid : true;
        sessionGridPrefs = { gap, order, avoid };
      }
    } catch {}
    return { ...sessionGridPrefs };
  }

  function saveGridPrefs(prefs) {
    const gap = Number.isInteger(prefs?.gap) && prefs.gap >= 0 && prefs.gap <= 512 ? prefs.gap : 32;
    const order = ["compact", "name", "addition"].includes(prefs?.order) ? prefs.order : "compact";
    const avoid = typeof prefs?.avoid === "boolean" ? prefs.avoid : true;
    sessionGridPrefs = { gap, order, avoid };
    try { localStorage.setItem(GRID_PREFS_KEY, JSON.stringify(sessionGridPrefs)); } catch {}
  }

  function topUndo(snapshot) {
    if (!undoStack.length) return null;
    const entry = undoStack[undoStack.length - 1];
    return matches(snapshot, entry.projectId, entry.after) ? entry : null;
  }

  function clearGuides() {
    guides?.remove();
    guides = null;
  }

  function toggleSnap() {
    snapEnabled = !snapEnabled;
    clearGuides();
    try { localStorage.setItem(SNAP_KEY, snapEnabled ? "1" : "0"); } catch {}
    globalThis.__jsbToast?.(snapEnabled ? "已开启对齐吸附，拖动时按住 Ctrl 可临时关闭" : "已关闭对齐吸附", { duration: 2600 });
  }

  // React Flow supplies unscaled positions for the current drag, including its final drop.
  // Read the viewport once per change set. Never measure hundreds of DOM nodes per frame.
  function adjustChanges(changes, nodes, stage) {
    const moves = changes.filter(c => c.type === "position" && c.position && typeof c.dragging === "boolean");
    if (!moves.length) return changes;
    const active = moves.some(c => c.dragging);
    const wasDragging = dragging;
    dragging = active;
    if (!snapEnabled || bypass || (!active && !wasDragging) || !stage) {
      clearGuides();
      return changes;
    }
    const viewport = stage.querySelector(".react-flow__viewport");
    if (!viewport) { clearGuides(); return changes; }
    const matrix = new DOMMatrixReadOnly(getComputedStyle(viewport).transform);
    const zoom = matrix.a;
    const width = stage.clientWidth, height = stage.clientHeight;
    const moving = new Map(moves.map(m => [m.id, m.position]));
    const group = [], targets = [];
    for (const node of nodes) {
      const w = node.measured?.width || node.initialWidth;
      const h = node.measured?.height || node.initialHeight;
      if (!(w > 0 && h > 0)) continue;
      const position = moving.get(node.id) || node.position;
      if (moving.has(node.id)) group.push({ position, width: w, height: h });
      else if ((position.x + w) * zoom + matrix.e >= 0 && position.x * zoom + matrix.e <= width
        && (position.y + h) * zoom + matrix.f >= 0 && position.y * zoom + matrix.f <= height) {
        targets.push({ position, width: w, height: h });
      }
    }
    const hit = group.length === moving.size && globalThis.__jsbNodeArrangePolicy?.snap(group, targets, zoom);
    if (!active || (!hit?.x && !hit?.y)) clearGuides();
    else {
      if (!guides?.isConnected) {
        guides = document.createElement("div");
        guides.className = "hj-snap-guides";
        guides.setAttribute("aria-hidden", "true");
        guides.append(document.createElement("i"), document.createElement("i"));
        stage.querySelector(CANVAS_SELECTOR)?.append(guides);
      }
      const [x, y] = guides.children;
      x.hidden = !hit.x;
      y.hidden = !hit.y;
      if (hit.x) x.style.left = (matrix.e + hit.x.line * zoom) + "px";
      if (hit.y) y.style.top = (matrix.f + hit.y.line * zoom) + "px";
    }
    if (!hit?.x && !hit?.y) return changes;
    return changes.map(c => c.type !== "position" || !c.position || !moving.has(c.id) ? c : {
      ...c, position: { x: c.position.x + (hit.x?.delta || 0), y: c.position.y + (hit.y?.delta || 0) }
    });
  }
  globalThis.__hjArrangeDrag = { adjustChanges };

  // Mirror the canvas renderer's initial dimensions for unmounted, off-screen nodes.
  function fallbackSize(node) {
    if (node.kind === "compare") return globalThis.__jsbCompareNodePolicy.normalizeCompareNode(node);
    const [width, height] = ({
      task: [660, 520], text: [260, 116], text_result: [360, 220], file: [300, 86]
    })[node.kind] || [320, 240];
    return node.kind === "file" ? { width, height } : { width: node.width ?? width, height: node.height ?? height };
  }

  function matches(snapshot, projectId, positions) {
    if (snapshot.projectId !== projectId) return false;
    const chosen = new Set(getSelectedIds(snapshot));
    const byId = new Map(snapshot.nodes.map(node => [node.id, node.position]));
    return chosen.size === positions.length && positions.every(p => chosen.has(p.id)
      && byId.get(p.id)?.x === p.x && byId.get(p.id)?.y === p.y);
  }

  async function commit(bridge, snapshot, positions, undo = false) {
    if (writing) throw new Error("正在保存上次排列");
    const byId = new Map(snapshot.nodes.map(node => [node.id, node.position]));
    const before = positions.map(({ id }) => ({ id, ...byId.get(id) }));
    if (matches(snapshot, snapshot.projectId, positions)) return;
    writing = true;
    try {
      await bridge.moveNodes(positions);
      if (undo) {
        undoStack.pop();
      } else {
        if (undoStack.length && undoStack[undoStack.length - 1].projectId !== snapshot.projectId) {
          undoStack = [];
        }
        undoStack.push({ projectId: snapshot.projectId, before, after: positions });
        if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
      }
    } finally { writing = false; }
  }

  function openGrid(canvas) {
    if (writing || document.querySelector("dialog[open]")) return;
    closeMenu();
    const bridge = getBridge();
    const snapshot = bridge?.getSnapshot();
    const ids = getSelectedIds(snapshot);
    if (ids.length < 2) return showToast("请至少选择两个节点");
    let nodes;
    try { nodes = collectLayoutNodes(snapshot, ids, "grid"); }
    catch (error) { return showToast(error.message); }
    const selected = new Set(ids);
    const before = nodes.filter(n => selected.has(n.id)).map(n => ({ id: n.id, ...n.position }));
    const prefs = readGridPrefs();
    const dialog = document.createElement("dialog");
    dialog.className = "hj-grid-dialog";
    dialog.setAttribute("aria-label", "智能网格");
    dialog.innerHTML = `
      <header><strong>智能网格</strong><span>已选 ${ids.length} 个节点</span></header>
      <div class="hj-grid-presets" role="group" aria-label="快捷布局预设">
        <button type="button" data-grid-preset="auto">自动</button>
        <button type="button" data-grid-preset="row">单行</button>
        <button type="button" data-grid-preset="column">单列</button>
        <button type="button" data-grid-preset="2" ${ids.length < 2 ? "disabled" : ""}>2 列</button>
        <button type="button" data-grid-preset="3" ${ids.length < 3 ? "disabled" : ""}>3 列</button>
        <button type="button" data-grid-preset="4" ${ids.length < 4 ? "disabled" : ""}>4 列</button>
      </div>
      <div class="hj-grid-fields">
        <label>列数<input name="columns" type="number" min="1" max="${ids.length}" step="1" placeholder="自动"></label>
        <label>间距（画布单位）<input name="gap" type="number" min="0" max="512" step="1" value="${prefs.gap}"></label>
        <label>排列顺序<select name="order"><option value="compact">从上到下</option><option value="name">按名称</option><option value="addition">按加入顺序</option></select></label>
      </div>
      <label class="hj-grid-check"><input type="checkbox" name="avoid" ${prefs.avoid ? "checked" : ""}>避开未选节点</label>
      <canvas width="960" height="400" aria-label="排列后的位置示意"></canvas>
      <p role="status"></p>
      <footer><button type="button" name="cancel">取消</button><button type="button" name="apply">应用排列</button></footer>`;
    const field = name => dialog.querySelector('[name="' + name + '"]');
    field("order").value = prefs.order;
    const apply = field("apply"), note = dialog.querySelector("p");
    const preview = dialog.querySelector("canvas"), ctx = preview.getContext("2d");
    const presetButtons = [...dialog.querySelectorAll("[data-grid-preset]")];
    function syncPresets() {
      const raw = field("columns").value.trim();
      const col = raw ? Number(raw) : null;
      for (const btn of presetButtons) {
        const key = btn.getAttribute("data-grid-preset");
        const active = (key === "auto" && col === null)
          || (key === "row" && col === ids.length)
          || (key === "column" && col === 1)
          || (Number(key) > 1 && col === Number(key));
        btn.setAttribute("aria-pressed", String(active));
      }
    }
    for (const btn of presetButtons) {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-grid-preset");
        if (key === "auto") field("columns").value = "";
        else if (key === "row") field("columns").value = String(ids.length);
        else if (key === "column") field("columns").value = "1";
        else field("columns").value = key;
        paint();
      });
    }
    const byId = new Map(nodes.map(n => [n.id, n]));
    function options() {
      return { action: "grid", selectedIds: ids, avoid: field("avoid").checked, order: field("order").value,
        columns: field("columns").value ? field("columns").valueAsNumber : undefined, gap: field("gap").valueAsNumber };
    }
    let plan;
    function paint() {
      syncPresets();
      ctx.clearRect(0, 0, preview.width, preview.height);
      const config = options();
      plan = globalThis.__jsbNodeArrangePolicy.plan({ nodes, ...config });
      apply.disabled = !plan.ok || field("columns").validity.badInput;
      if (apply.disabled) {
        note.textContent = plan.reason || "请填写有效的列数";
        return;
      }
      const positions = plan.positions;
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const p of positions) {
        const n = byId.get(p.id);
        left = Math.min(left, p.x); top = Math.min(top, p.y);
        right = Math.max(right, p.x + n.width); bottom = Math.max(bottom, p.y + n.height);
      }
      const scale = Math.min(910 / (right - left), 360 / (bottom - top));
      const x0 = (960 - (right - left) * scale) / 2, y0 = (400 - (bottom - top) * scale) / 2;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "bold 22px sans-serif";
      for (const [i, p] of positions.entries()) {
        const n = byId.get(p.id);
        const w = n.width * scale, h = n.height * scale;
        const x = x0 + (p.x - left) * scale, y = y0 + (p.y - top) * scale;
        ctx.fillStyle = "#20685e"; ctx.strokeStyle = "#69d6c1"; ctx.lineWidth = 2;
        ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
        ctx.fillStyle = "#effffa";
        if (w >= 62 && h >= 32) ctx.fillText(String(i + 1), x + w / 2, y + h / 2);
      }
      note.textContent = `${plan.columns} 列 × ${plan.rows} 行 · 数字表示加入顺序`
        + (plan.shift ? " · 整组右移 " + Math.round(plan.shift) + " 避让" : !config.avoid ? " · 可能覆盖其他节点" : "");
    }
    dialog.addEventListener("input", paint);
    dialog.addEventListener("keydown", e => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.isComposing && e.target.tagName === "INPUT") { e.preventDefault(); apply.click(); }
    });
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    field("cancel").onclick = () => dialog.close();
    apply.onclick = async () => {
      if (writing || !plan?.ok) return;
      apply.disabled = true;
      try {
        const live = getBridge(), current = live?.getSnapshot();
        if (!canvas.isConnected || !current || !matches(current, snapshot.projectId, before)) throw new Error("画布或选择已变化");
        const liveNodes = collectLayoutNodes(current, ids, "grid");
        if (liveNodes.some(n => selected.has(n.id) &&
          (n.width !== byId.get(n.id)?.width || n.height !== byId.get(n.id)?.height))) throw new Error("节点尺寸已变化");
        const config = options();
        const fresh = globalThis.__jsbNodeArrangePolicy.plan({ nodes: liveNodes, ...config });
        if (!fresh.ok || JSON.stringify(fresh.positions) !== JSON.stringify(plan.positions)) throw new Error("节点尺寸或障碍位置已变化");
        await commit(live, current, fresh.positions);
        saveGridPrefs(config);
        dialog.close();
      } catch (error) { note.textContent = error.message + "，请取消后重新打开。"; }
    };
    document.body.append(dialog);
    paint();
    dialog.showModal();
  }

  function getBridge() {
    const bridge = globalThis.__jsbCanvasArrangeBridge;
    return bridge &&
      typeof bridge.getSnapshot === "function" &&
      typeof bridge.moveNodes === "function"
      ? bridge
      : null;
  }

  function getSelectedIds(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.selectedNodeIds)) {
      return [];
    }
    const knownIds = new Set(
      snapshot.nodes
        .filter((node) => node && node.id != null)
        .map((node) => String(node.id)),
    );
    return [...new Set(snapshot.selectedNodeIds.map((id) => (id == null ? "" : String(id))).filter(Boolean))]
      .filter((id) => knownIds.has(id));
  }

  function showToast(message) {
    if (typeof globalThis.__jsbToast === "function") {
      globalThis.__jsbToast(message, { type: "warning", duration: 5000 });
    }
  }

  function closeMenu() {
    if (!currentMenu) return;
    currentMenu.element.remove();
    currentMenu = null;
  }

  function readRenderedSizes() {
    const sizes = new Map();
    for (const element of document.querySelectorAll(CANVAS_SELECTOR + " .react-flow__node")) {
      const id = element.getAttribute("data-nodeid") || element.getAttribute("data-id");
      if (!id) continue;
      sizes.set(String(id), { width: element.offsetWidth, height: element.offsetHeight });
    }
    return sizes;
  }

  function collectLayoutNodes(snapshot, selectedIds, action) {
    const selectedSet = new Set(selectedIds);
    const packing = COMPACT_ACTIONS.has(action);
    const sourceNodes = packing
      ? snapshot.nodes
      : snapshot.nodes.filter((node) => selectedSet.has(String(node.id)));
    const renderedSizes = readRenderedSizes();

    return sourceNodes.map((node, index) => {
      const id = String(node.id);
      const measured = renderedSizes.get(id);
      const size = measured?.width && measured.height ? measured : fallbackSize(node);
      if (!size || size.width <= 0 || size.height <= 0) {
        throw new Error("无法读取节点尺寸，请稍后重试");
      }
      return {
        id,
        kind: node.kind,
        position: node.position,
        width: size.width,
        height: size.height,
        label: node.label,
        graphOrder: Number.isFinite(Number(node.graphOrder)) ? Number(node.graphOrder) : index,
      };
    });
  }

  async function runAction(action) {
    if (!currentMenu || currentMenu.busy) return;
    const menuState = currentMenu;
    menuState.busy = true;
    for (const button of menuState.element.querySelectorAll("button:not(:disabled)")) {
      button.disabled = true;
    }

    try {
      const bridge = getBridge();
      if (!bridge) throw new Error("画布尚未准备好，请稍后重试");
      const snapshot = bridge.getSnapshot();
      const selectedIds = getSelectedIds(snapshot);
      if (selectedIds.length < 2) throw new Error("请至少选择两个节点");
      if (
        (action === "distribute-horizontal" || action === "distribute-vertical") &&
        selectedIds.length < 3
      ) {
        throw new Error("至少选择三个节点才能分布");
      }

      if (action === "undo") {
        const entry = topUndo(snapshot);
        if (!entry) throw new Error("选择或位置已变化，无法撤销");
        await commit(bridge, snapshot, entry.before, true);
        closeMenu();
        return;
      }
      const policy = globalThis.__jsbNodeArrangePolicy;
      if (!policy || typeof policy.plan !== "function") {
        throw new Error("排列功能尚未准备好，请稍后重试");
      }
      const result = policy.plan({
        nodes: collectLayoutNodes(snapshot, selectedIds, action),
        selectedIds,
        action,
        gap: 32,
      });
      if (!result?.ok) throw new Error(result?.reason || "排列计算失败");

      await commit(bridge, snapshot, result.positions);
      closeMenu();
    } catch (error) {
      closeMenu();
      showToast("节点排列未完成：" + (error?.message || "请稍后重试"));
    }
  }

  function createMenu(canvas, x, y, selectedCount, snapshot) {
    closeMenu();
    const menu = document.createElement("div");
    menu.className = "jsb-node-arrange-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "排列选中节点");

    function quick(label, name, handler) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "jsb-node-arrange-menu__action";
      button.dataset.arrange = name;
      button.textContent = label;
      button.setAttribute("role", "menuitem");
      button.onclick = handler;
      menu.append(button);
      return button;
    }
    quick("智能网格    Ctrl+Shift+L", "grid", () => openGrid(canvas));
    const groups = [
      {
        label: "排列",
        actions: [
          ["单行横排", "row"],
          ["单列竖排", "column"],
          ["紧凑排布", "compact"],
          ["按名称", "name"],
          ["按加入顺序", "addition"],
          ["随机排列", "random"],
        ],
      },
      {
        label: "对齐",
        actions: [
          ["左对齐", "align-left"],
          ["右对齐", "align-right"],
          ["上对齐", "align-top"],
          ["下对齐", "align-bottom"],
          ["水平居中", "center-x"],
          ["垂直居中", "center-y"],
          ["堆叠", "stack"],
        ],
      },
      {
        label: "分布",
        actions: [
          ["水平分布", "distribute-horizontal"],
          ["垂直分布", "distribute-vertical"],
        ],
      },
    ];

    for (const group of groups) {
      const item = document.createElement("div");
      item.className = "jsb-node-arrange-menu__item";
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "jsb-node-arrange-menu__trigger";
      trigger.setAttribute("role", "menuitem");
      trigger.setAttribute("aria-haspopup", "menu");
      trigger.setAttribute("aria-expanded", "false");
      trigger.append(document.createTextNode(group.label));
      const arrow = document.createElement("span");
      arrow.className = "jsb-node-arrange-menu__arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "›";
      trigger.append(arrow);

      const submenu = document.createElement("div");
      submenu.className = "jsb-node-arrange-menu__submenu";
      submenu.setAttribute("role", "menu");
      for (const [label, action] of group.actions) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "jsb-node-arrange-menu__action";
        button.setAttribute("role", "menuitem");
        button.textContent = label;
        button.dataset.arrange = action;
        if (
          selectedCount < 3 &&
          (action === "distribute-horizontal" || action === "distribute-vertical")
        ) {
          button.disabled = true;
          button.title = "至少选择三个节点";
        }
        button.addEventListener("click", () => runAction(action));
        submenu.append(button);
      }

      trigger.addEventListener("click", () => {
        for (const openItem of menu.querySelectorAll(".jsb-node-arrange-menu__item.is-open")) {
          if (openItem === item) continue;
          openItem.classList.remove("is-open");
          openItem
            .querySelector(".jsb-node-arrange-menu__trigger")
            ?.setAttribute("aria-expanded", "false");
        }
        const expanded = item.classList.toggle("is-open");
        trigger.setAttribute("aria-expanded", String(expanded));
      });
      item.append(trigger, submenu);
      menu.append(item);
    }

    const snap = quick("对齐吸附     " + (snapEnabled ? "已开启" : "已关闭"), "snap", () => { closeMenu(); toggleSnap(); });
    snap.setAttribute("role", "menuitemcheckbox");
    snap.setAttribute("aria-checked", String(snapEnabled));
    snap.title = "Ctrl+Shift+. 切换，拖动时按住 Ctrl 临时关闭";
    if (topUndo(snapshot)) quick(undoStack.length > 1 ? `撤销上次排列（可撤 ${undoStack.length} 步）` : "撤销上次排列", "undo", () => runAction("undo"));
    document.body.append(menu);
    const openSubmenuLeft = x + MENU_WIDTH + SUBMENU_WIDTH + 8 > window.innerWidth;
    menu.classList.toggle("is-submenu-left", openSubmenuLeft);
    const left = openSubmenuLeft
      ? Math.max(8, x - MENU_WIDTH)
      : Math.min(x, window.innerWidth - MENU_WIDTH - 8);
    const top = Math.max(
      8,
      Math.min(y, window.innerHeight - Math.max(menu.offsetHeight, SUBMENU_MAX_HEIGHT) - 8),
    );
    menu.style.left = String(left) + "px";
    menu.style.top = String(top) + "px";
    for (const submenu of menu.querySelectorAll(".jsb-node-arrange-menu__submenu")) {
      const offset = submenu.parentElement.getBoundingClientRect().top;
      submenu.style.top = Math.max(8 - offset, Math.min(-5, window.innerHeight - offset - SUBMENU_MAX_HEIGHT - 8)) + "px";
    }
    currentMenu = { element: menu, canvas, busy: false };
  }

  function onCanvasContextMenu(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (
      !target ||
      target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")
    ) {
      return;
    }
    const canvas = target.closest(CANVAS_SELECTOR);
    if (!canvas) return;

    const bridge = getBridge();
    if (!bridge) return;
    let snapshot;
    try {
      snapshot = bridge.getSnapshot();
    } catch {
      return;
    }
    const selectedCount = getSelectedIds(snapshot).length;
    if (selectedCount < 2) return;

    event.preventDefault();
    createMenu(canvas, event.clientX, event.clientY, selectedCount, snapshot);
  }

  function connectCanvas(canvas) {
    if (boundCanvases.has(canvas)) return;
    boundCanvases.add(canvas);
    canvas.addEventListener("contextmenu", onCanvasContextMenu, true);
  }

  function start() {
    for (const canvas of document.querySelectorAll(CANVAS_SELECTOR)) connectCanvas(canvas);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches(CANVAS_SELECTOR)) connectCanvas(node);
          for (const canvas of node.querySelectorAll(CANVAS_SELECTOR)) connectCanvas(canvas);
        }
      }
      if (currentMenu && !currentMenu.canvas.isConnected) closeMenu();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    window.addEventListener("blur", () => { bypass = dragging = false; clearGuides(); closeMenu(); });
    window.addEventListener("pointercancel", () => { dragging = false; clearGuides(); }, true);
    window.addEventListener("pointerup", () => clearGuides(), true);
    window.addEventListener("keydown", event => {
      bypass = event.ctrlKey || event.metaKey;
      if (bypass) clearGuides();
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || !event.shiftKey || !bypass
        || !["KeyL", "Period"].includes(event.code)
        || event.target.closest?.("input,textarea,select,button,[contenteditable]:not([contenteditable=false]),dialog,#jsb-workbench")
        || [...document.querySelectorAll("dialog[open], [role=dialog]:not([hidden]):not([aria-hidden=true])")].some(el => el.getClientRects().length)) return;
      const canvas = document.querySelector(CANVAS_SELECTOR);
      if (!canvas?.getClientRects().length || canvas.closest("[hidden],[inert]") || !getBridge()) return;
      event.preventDefault();
      if (event.code === "Period") toggleSnap();
      else openGrid(canvas);
    }, true);
    window.addEventListener("keyup", e => { bypass = e.ctrlKey || e.metaKey; }, true);
    document.addEventListener("pointerdown", (event) => {
      bypass = event.ctrlKey || event.metaKey;
      if (currentMenu && !currentMenu.element.contains(event.target)) closeMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && currentMenu) {
        event.preventDefault();
        closeMenu();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
