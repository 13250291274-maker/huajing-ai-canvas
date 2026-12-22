// Two real viewports share a grid cell in wipe mode. Clip both backgrounds as
// well as the images so transparent pixels never reveal the other result.
export function installGalleryComparison({ document, content, slots, toolbar, button, onPick }) {
  const stage = document.createElement("div");
  stage.className = "hj-gallery__compare-stage";
  const divider = document.createElement("div");
  divider.className = "hj-gallery__divider";
  divider.tabIndex = 0;
  divider.setAttribute("role", "slider");
  divider.setAttribute("aria-label", "对比分界线");
  divider.setAttribute("aria-valuemin", "0");
  divider.setAttribute("aria-valuemax", "100");
  divider.title = "拖动或按左右方向键调整，双击居中";
  const note = document.createElement("p");
  note.className = "hj-gallery__compare-note";
  note.setAttribute("role", "status");
  const side = button("并排", "side");
  const wipe = button("滑杆", "wipe");
  const link = button("联动平移", "link");
  const swap = button("交换左右", "swap");
  toolbar.append(side, wipe, link, swap);

  let split = 50;
  let linked = true;
  let overlay = false;
  let reversed = false;
  let pointer = null;
  let leader = slots[0];
  let inspecting = false;
  const mirrored = new WeakMap();
  const ordered = () => reversed ? [slots[1], slots[0]] : slots;
  const ready = () => slots.every(slot => slot.loaded);

  function position(value) {
    split = Math.min(100, Math.max(0, Math.round(value * 10) / 10));
    stage.style.setProperty?.("--split", split + "%");
    divider.setAttribute("aria-valuenow", String(split));
    divider.setAttribute("aria-valuetext", ordered()[0].letter + " 占 " + split + "%");
  }

  // Scroll events are asynchronous. Remember the *actual* rounded coordinates
  // written to the peer to avoid feedback loops with unequal image sizes.
  function sync(source) {
    if ((!linked && !overlay) || !ready() || source.frame.getAttribute("data-scale") !== "actual") return;
    const from = source.scroll;
    const to = (source === slots[0] ? slots[1] : slots[0]).scroll;
    const dx = from.scrollWidth - from.clientWidth;
    const dy = from.scrollHeight - from.clientHeight;
    if (dx > 0) to.scrollLeft = from.scrollLeft / dx * (to.scrollWidth - to.clientWidth);
    if (dy > 0) to.scrollTop = from.scrollTop / dy * (to.scrollHeight - to.clientHeight);
    mirrored.set(to, [to.scrollLeft, to.scrollTop]);
  }

  function refresh() {
    wipe.disabled = !ready();
    const actual = slots[0].frame.getAttribute("data-scale") === "actual";
    const center = actual && ready() && !inspecting;
    inspecting = actual && ready();
    if (wipe.disabled) overlay = false;
    stage.setAttribute("data-mode", overlay ? "wipe" : "side");
    divider.hidden = !overlay;
    side.setAttribute("aria-pressed", String(!overlay));
    wipe.setAttribute("aria-pressed", String(overlay));
    link.setAttribute("aria-pressed", String(overlay || linked));
    link.disabled = overlay || !actual || !ready();
    link.title = overlay ? "滑杆模式始终同步" : "在 100% 下按相对滚动位置联动";
    for (const slot of slots) slot.pick.disabled = !slot.loaded;
    if (!ready()) {
      note.textContent = slots.some(s => s.failed) ? "原图读取失败，请重试后再使用滑杆。" : "正在读取两张原图…";
      return;
    }
    const [a, b] = slots.map(slot => slot.image);
    const unequal = a.naturalWidth !== b.naturalWidth || a.naturalHeight !== b.naturalHeight;
    // At 1:1 the smaller image sits at the center of the same virtual canvas.
    stage.style.setProperty?.("--pair-width", Math.max(a.naturalWidth, b.naturalWidth) + "px");
    stage.style.setProperty?.("--pair-height", Math.max(a.naturalHeight, b.naturalHeight) + "px");
    const hints = [];
    if (overlay) hints.push("拖动分界线或按 ← →，双击分界线居中");
    if (actual) hints.push("拖动图片查看细节");
    if (unequal) hints.push(overlay
      ? (actual ? "尺寸不同，按原始像素居中对齐" : "尺寸不同，分别等比适应窗口")
      : "尺寸不同，联动按滚动比例同步");
    note.textContent = hints.join(" · ") || "切换至 100% 可联动查看细节";
    if (center) {
      for (const { scroll } of slots) {
        scroll.scrollLeft = (scroll.scrollWidth - scroll.clientWidth) / 2;
        scroll.scrollTop = (scroll.scrollHeight - scroll.clientHeight) / 2;
        mirrored.set(scroll, [scroll.scrollLeft, scroll.scrollTop]);
      }
    }
    sync(leader);
  }

  function arrange() {
    const [left, right] = ordered();
    for (const slot of [left, right]) {
      slot.scroll.setAttribute("data-side", slot === left ? "left" : "right");
      slot.scroll.setAttribute("data-letter", slot.letter);
    }
    // Keep the image nodes and object URLs alive when changing the order.
    if (!stage.parentElement) {
      stage.append(left.scroll, right.scroll, divider);
      content.append(stage, note, left.entry, right.entry);
    } else {
      // Do not reparent a scrolled viewport. Chromium would reset its offset.
      left.scroll.style.order = "0";
      right.scroll.style.order = "1";
      content.append(left.entry, right.entry);
    }
    position(split);
    refresh();
  }

  slots.forEach((slot, index) => {
    slot.letter = index ? "B" : "A";
    slot.heading.textContent = slot.letter + " · " + slot.image.alt;
    slot.pick = button("只选 " + slot.letter, "pick-" + slot.letter);
    slot.pick.title = "仅勾选这张图并返回画廊，不删除文件";
    slot.pick.addEventListener("click", () => onPick(slot.item));
    slot.heading.append(slot.pick);
    slot.scroll.addEventListener("scroll", () => {
      const last = mirrored.get(slot.scroll);
      mirrored.delete(slot.scroll);
      if (last && last[0] === slot.scroll.scrollLeft && last[1] === slot.scroll.scrollTop) return;
      leader = slot;
      sync(slot);
    });
  });
  function switchMode(next) {
    if (next === overlay) return;
    const { scroll } = leader;
    const x = scroll.scrollLeft - (scroll.scrollWidth - scroll.clientWidth) / 2;
    const y = scroll.scrollTop - (scroll.scrollHeight - scroll.clientHeight) / 2;
    overlay = next;
    refresh();
    if (inspecting) {
      // Preserve the point under the center as the viewport width changes.
      for (const { scroll: target } of slots) {
        target.scrollLeft = x + (target.scrollWidth - target.clientWidth) / 2;
        target.scrollTop = y + (target.scrollHeight - target.clientHeight) / 2;
        mirrored.set(target, [target.scrollLeft, target.scrollTop]);
      }
      sync(leader);
    }
    if (overlay) divider.focus?.();
  }
  side.addEventListener("click", () => switchMode(false));
  wipe.addEventListener("click", () => switchMode(true));
  link.addEventListener("click", () => { linked = !linked; refresh(); });
  swap.addEventListener("click", () => { reversed = !reversed; arrange(); });

  divider.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointer !== null) return;
    pointer = event.pointerId;
    divider.setPointerCapture?.(pointer);
    divider.focus?.();
    event.preventDefault();
  });
  divider.addEventListener("pointermove", event => {
    if (event.pointerId !== pointer) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width) position(100 * (event.clientX - rect.left) / rect.width);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    divider.addEventListener(type, event => { if (pointer === event.pointerId) pointer = null; });
  }
  divider.addEventListener("dblclick", () => position(50));
  arrange();
  return {
    refresh,
    items: () => ordered().map(slot => slot.item),
    handleKey(event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const lower = typeof event.key === "string" ? event.key.toLowerCase() : "";
      if (lower === "w" && !wipe.disabled) {
        event.preventDefault?.();
        switchMode(!overlay);
        return;
      }
      if (lower === "s") {
        event.preventDefault?.();
        reversed = !reversed;
        arrange();
        return;
      }
      if (lower === "l" && !link.disabled) {
        event.preventDefault?.();
        linked = !linked;
        refresh();
        return;
      }
      if (!overlay) return;
      const step = event.shiftKey ? 10 : 1;
      const values = { ArrowLeft: split - step, ArrowRight: split + step, Home: 0, End: 100 };
      if (!Object.hasOwn(values, event.key)) return;
      event.preventDefault?.();
      position(values[event.key]);
    }
  };
}
