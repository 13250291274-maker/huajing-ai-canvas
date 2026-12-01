(() => {
  "use strict";

  const CANVAS_SELECTOR = ".react-flow";
  const MENU_WIDTH = 172;
  const SUBMENU_WIDTH = 176;
  const SUBMENU_MAX_HEIGHT = 180;
  const COMPACT_ACTIONS = new Set(["compact", "name", "addition", "random"]);
  const boundCanvases = new WeakSet();
  let currentMenu = null;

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
      const size = renderedSizes.get(id);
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

      await bridge.moveNodes(result.positions);
      closeMenu();
    } catch (error) {
      closeMenu();
      showToast("节点排列未完成：" + (error?.message || "请稍后重试"));
    }
  }

  function createMenu(canvas, x, y, selectedCount) {
    closeMenu();
    const menu = document.createElement("div");
    menu.className = "jsb-node-arrange-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "排列选中节点");

    const groups = [
      {
        label: "排列",
        actions: [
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
    createMenu(canvas, event.clientX, event.clientY, selectedCount);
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

    document.addEventListener("pointerdown", (event) => {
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
