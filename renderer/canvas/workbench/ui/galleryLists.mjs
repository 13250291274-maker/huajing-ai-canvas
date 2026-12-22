import { openProofBook } from "./proofBook.mjs";
import { createGalleryLists, NAME_LIMIT, serializeGalleryList } from "../domain/galleryLists.mjs";

function safeFileName(name) {
  return String(name || "gallery-list")
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 60) || "gallery-list";
}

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
  const updateList = button("update", "更新已选");
  updateList.title = "用当前勾选覆盖所选清单，保留原名称";
  const renameList = button("rename", "重命名");
  renameList.title = "用输入框中的名称重命名所选清单";
  const exportList = button("export", "导出清单");
  exportList.title = "导出为 .huajing-list.json 文件，便于备份或跨机共享";
  const importList = button("import", "导入清单");
  importList.title = "从 .huajing-list.json 文件导入当前画布的选图清单";
  const importInput = document.createElement("input");
  importInput.type = "file";
  importInput.accept = ".json,application/json";
  importInput.hidden = true;
  importInput.setAttribute("data-action", "import-gallery-list-input");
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
  const manageGroup = document.createElement("div");
  manageGroup.className = "hj-gallery__lists-manage";
  saveGroup.append(name, save);
  loadGroup.append(pick, load, append, proof, remove);
  manageGroup.append(updateList, renameList, exportList, importList);
  form.append(saveGroup, loadGroup, manageGroup);
  panel.append(form, footer);
  let store, rows = [], busy = false, pending = null;
  const hint = "仅保存在本机当前画布下。恢复会替换当前选择，追加会保留原顺序并跳过重复项，支持 JSON 导入导出。";
  function status(text = hint) {
    message.textContent = text;
    confirm.hidden = cancel.hidden = !pending;
  }
  function update(count = selected().length) {
    save.disabled = busy || !count || !store;
    updateList.disabled = busy || !count || !rows.length || !store;
    pick.disabled = proof.disabled = load.disabled = append.disabled = remove.disabled =
      renameList.disabled = exportList.disabled = busy || !rows.length;
    importList.disabled = busy || !store;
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
      if (action === "update") {
        const items = selected();
        const next = store.update(row, items);
        state.chosen = row.name;
        display(next, `已用当前 ${items.length} 项更新「${row.name}」。`);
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
    if (action === "delete" || action === "update" || (action === "load" && selected().length)) {
      pending = () => apply(action, row);
      confirm.textContent = action === "delete" ? "确认删除" : action === "update" ? "确认覆盖" : "确认替换";
      status(action === "delete"
        ? `删除「${row.name}」？只删除本机清单。`
        : action === "update"
          ? `用当前 ${selected().length} 项覆盖「${row.name}」？原清单顺序将被替换。`
          : `用「${row.name}」替换当前 ${selected().length} 项选择？未保存的顺序将丢失。`);
      cancel.focus();
    } else return apply(action, row);
  }
  confirm.addEventListener("click", () => pending?.());
  cancel.addEventListener("click", () => { update(); status(); pick.focus(); });
  load.addEventListener("click", () => choose("load"));
  append.addEventListener("click", () => choose("append"));
  remove.addEventListener("click", () => choose("delete"));
  updateList.addEventListener("click", () => {
    if (!selected().length) return;
    choose("update");
  });
  renameList.addEventListener("click", () => {
    const row = rows.find(candidate => candidate.name === pick.value);
    if (busy || !store || !row) return;
    const nextName = name.value.trim();
    if (!nextName) {
      name.value = state.name = row.name;
      name.focus();
      name.select?.();
      status(`请在输入框修改「${row.name}」的新名称，再点击「重命名」。`);
      return;
    }
    try {
      const next = store.rename(row, nextName);
      state.chosen = nextName;
      name.value = state.name = "";
      display(next, `已将「${row.name}」重命名为「${nextName}」。`);
    } catch (error) { update(); status(error.message); }
  });
  exportList.addEventListener("click", () => {
    const row = rows.find(candidate => candidate.name === pick.value);
    if (busy || !store || !row) return;
    try {
      const json = serializeGalleryList(projectId, row);
      const blob = new Blob([json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${safeFileName(row.name)}.huajing-list.json`;
      document.body?.append?.(link);
      link.click?.();
      link.remove?.();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status(`已导出「${row.name}」（${row.refs.length} 项）为 JSON 文件。`);
    } catch (error) { status(error.message || "导出清单失败。"); }
  });
  importList.addEventListener("click", () => {
    if (busy || !store) return;
    importInput.value = "";
    importInput.click();
  });
  importInput.addEventListener("change", async () => {
    const file = importInput.files?.[0];
    importInput.value = "";
    if (!file || busy || !store) return;
    busy = true;
    update();
    try {
      const text = await file.text();
      const result = store.importList(text);
      state.chosen = result.importedName;
      display(result.rows, `已导入「${result.importedName}」，共 ${result.count} 项${result.renamed ? "（已自动重命名避免覆盖）" : ""}。`);
    } catch (error) {
      status(error.message || "导入清单失败。");
    } finally {
      busy = false;
      update();
    }
  });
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
