import { openProofBook } from "./proofBook.mjs";
import { createGalleryLists, NAME_LIMIT } from "../domain/galleryLists.mjs";

export function createListControls({ document, projectId, state, selected, restore, send }) {
  const panel = document.createElement("section");
  panel.className = "hj-gallery__lists";
  panel.id = "hj-gallery-lists";
  panel.setAttribute("aria-label", "本机选图清单");
  function button(action, text) {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = text;
    el.className = "hj-gallery__button";
    el.setAttribute("data-action", action + "-gallery-list");
    return el;
  }
  const toggle = button("toggle", "本机清单");
  toggle.setAttribute("aria-controls", panel.id);

  const form = document.createElement("form");
  const name = document.createElement("input");
  name.className = "wb-input";
  name.maxLength = NAME_LIMIT;
  name.placeholder = "新清单名称，如「主图初选」";
  name.setAttribute("aria-label", "新清单名称");
  name.value = state.name || "";
  name.addEventListener("input", () => { state.name = name.value; });
  const save = button("save", "保存已选");
  save.type = "submit";
  save.className += " hj-gallery__button--primary";
  const pick = document.createElement("select");
  pick.className = "wb-input";
  pick.setAttribute("aria-label", "已保存的选图清单");
  const load = button("load", "恢复");
  const append = button("append", "追加");
  const proof = button("proof", "客户选片");
  proof.title = "制作带编号的 PDF，或按客户回复生成新清单";
  let closeProof;
  const remove = button("delete", "删除");
  const message = document.createElement("span");
  message.className = "hj-gallery__meta";
  message.setAttribute("role", "status");
  const confirm = button("confirm", "确认");
  const cancel = button("cancel", "取消");
  const footer = document.createElement("div");
  footer.append(message, confirm, cancel);
  const saveGroup = document.createElement("div");
  const loadGroup = document.createElement("div");
  saveGroup.append(name, save);
  loadGroup.append(pick, load, append, proof, remove);
  form.append(saveGroup, loadGroup);
  panel.append(form, footer);
  let store, rows = [], busy = false, pending = null;
  const hint = "仅保存在本机当前画布下。恢复会替换当前选择，追加会保留原顺序并跳过重复项。";
  function status(text = hint) {
    message.textContent = text;
    confirm.hidden = cancel.hidden = !pending;
  }
  function update(count = selected().length) {
    save.disabled = busy || !count || !store;
    pick.disabled = proof.disabled = load.disabled = append.disabled = remove.disabled = busy || !rows.length;
    if (pending) { pending = null; status(); }
  }
  function display(next, text) {
    rows = next;
    pick.replaceChildren();
    for (const row of rows) {
      const option = document.createElement("option");
      option.value = row.name;
      option.textContent = row.name + " · " + row.refs.length + " 项";
      pick.append(option);
    }
    if (!rows.length) {
      const empty = document.createElement("option");
      empty.textContent = "暂无已保存清单";
      pick.append(empty);
    }
    if (rows.some(row => row.name === state.chosen)) pick.value = state.chosen;
    state.chosen = pick.value;
    toggle.textContent = rows.length ? "本机清单 (" + rows.length + ")" : "本机清单";
    update();
    status(text);
  }
  function show(open) {
    state.open = open;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      try {
        store = createGalleryLists(projectId);
        display(store.read());
      }
      catch (error) { display([], error.message); }
    }
  }
  toggle.addEventListener("click", () => {
    show(!state.open);
    if (state.open) (selected().length || !rows.length ? name : pick).focus();
  });
  pick.addEventListener("change", () => { state.chosen = pick.value; update(); status(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (busy || !store || !selected().length) return;
    try {
      const next = store.save(name.value, selected());
      state.chosen = next[0].name;
      name.value = state.name = "";
      display(next, `已保存「${state.chosen}」，共 ${next[0].refs.length} 项。`);
    } catch (error) { update(); status(error.message); }
  });
  async function apply(action, row) {
    if (busy || !row) return;
    busy = true;
    update();
    try {
      if (action === "delete") {
        display(store.remove(row), "已删除清单，当前选择和原图均保留。");
        return;
      }
      status("正在核对素材编号…");
      await restore(row.refs, action === "append");
      status();
    } catch (error) { status(error.message); }
    finally { busy = false; update(); }
  }
  function choose(action) {
    const row = rows.find(row => row.name === pick.value);
    if (!row || busy) return;
    if (action === "delete" || (action === "load" && selected().length)) {
      pending = () => apply(action, row);
      confirm.textContent = action === "delete" ? "确认删除" : "确认替换";
      status(action === "delete" ? `删除「${row.name}」？只删除本机清单。`
        : `用「${row.name}」替换当前 ${selected().length} 项选择？未保存的顺序将丢失。`);
      cancel.focus();
    } else return apply(action, row);
  }
  confirm.addEventListener("click", () => pending?.());
  cancel.addEventListener("click", () => { update(); status(); pick.focus(); });
  load.addEventListener("click", () => choose("load"));
  append.addEventListener("click", () => choose("append"));
  remove.addEventListener("click", () => choose("delete"));
  proof.addEventListener("click", () => {
    const row = rows.find(row => row.name === pick.value);
    if (busy || !row || closeProof) return;
    update();
    closeProof = openProofBook({
      document, host: panel, projectId, row, send,
      savePicks(value, items) {
        const next = store.save(value, items);
        state.chosen = next[0].name;
        display(next, `已另存「${state.chosen}」，共 ${items.length} 张。点「恢复」查看回选结果。`);
      },
      onClose() { closeProof = null; }
    });
  });
  show(Boolean(state.open));
  return { toggle, panel, update, dispose: () => closeProof?.() };
}
