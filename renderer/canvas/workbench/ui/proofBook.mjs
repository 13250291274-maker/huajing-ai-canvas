import { buildProofPdf, MAX_PROOF_ITEMS, parsePicks, proofCode } from "../domain/proofBook.mjs";
import { renderProofPages } from "../services/proofBook.mjs";
import { NAME_LIMIT } from "../domain/galleryLists.mjs";

function countRawPickNumbers(text) {
  const parts = String(text || "").normalize("NFKC").replace(/\s*[-–—~至]\s*/gu, "-").split(/[\s,、;]+/u).filter(Boolean);
  let total = 0;
  for (const part of parts) {
    const match = /^#?(\d{1,3})(?:-#?(\d{1,3}))?$/.exec(part);
    if (!match) return 0;
    const first = Number(match[1]), last = Number(match[2] || match[1]);
    total += last - first + 1;
  }
  return total;
}

export function buildProofShareMessage(titleText, code, count) {
  const heading = String(titleText || "").trim() || "作品选片";
  return `【${heading}】\n选片册号：${code}\n共 ${count} 张，请查看选片 PDF 后直接回复「册号 + 选中的图片编号」（例如：${code}，选 1、3、5-8）。`;
}

export function openProofBook({ document, host, projectId, row, send, savePicks, onClose }) {
  const make = (tag, text = "", cls = "") => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  };
  const button = (key, label, primary = false) => {
    const el = make("button", label, "hj-gallery__button" + (primary ? " hj-gallery__button--primary" : ""));
    el.type = "button";
    el.setAttribute("data-proof", key);
    return el;
  };
  const field = (label, key, control) => {
    const wrap = make("label", label);
    control.className = "wb-input";
    control.setAttribute("data-proof", key);
    wrap.append(control);
    return wrap;
  };
  const dialog = make("dialog", "", "hj-proof");
  dialog.setAttribute("aria-label", "客户选片");
  const header = make("header");
  const close = button("close", "关闭");
  const source = make("span", row.name + " · " + row.refs.length + " 张", "hj-gallery__meta");
  header.append(make("strong", "客户选片"), source, close);
  const book = make("section"), reply = make("section");
  const tabs = make("nav");
  const design = button("design", "制作选片册"), feedback = button("feedback", "录入回选");
  tabs.append(design, feedback);
  const title = make("input");
  title.maxLength = 32;
  title.placeholder = "作品选片";
  const layout = make("select");
  for (const [n, label] of [[6, "最多 6 张"], [12, "最多 12 张"]]) {
    const option = make("option", label);
    option.value = String(n);
    layout.append(option);
  }
  const build = button("build", "生成预览", true);
  const save = button("save", "保存 PDF");
  const copySummary = button("copy-summary", "复制选片话术");
  copySummary.title = "复制包含册号与编号回复示例的文本，直接发给客户";
  const stop = button("stop", "停止生成");
  const settings = make("div", "", "hj-proof__settings");
  settings.append(field("对外标题", "title", title), field("每页", "layout", layout), build, stop, save, copySummary);
  const preview = make("div", "", "hj-proof__preview");
  const image = make("img");
  image.alt = "选片册页面预览";
  const pagesNav = make("nav");
  const previous = button("previous", "上一页"), next = button("next", "下一页");
  const pageLabel = make("span"), zoom = button("zoom", "放大");
  pagesNav.append(previous, pageLabel, next, zoom);
  preview.append(image);
  const hint = make("p", "A4 竖版，图片完整显示。只包含标题、图片、编号和选片说明。请保留原清单用于回选。");
  book.append(settings, hint, pagesNav, preview);

  const codeInput = make("input"), picks = make("textarea"), name = make("input");
  codeInput.placeholder = "输入 PDF 页眉中的 10 位册号";
  codeInput.maxLength = 20;
  const fillCode = button("fill-code", "填入本清单册号");
  fillCode.title = "自动填入当前清单对应的 10 位册号";
  const codeField = make("label", "册号");
  const codeRow = make("div", "", "hj-proof__code-row");
  codeInput.className = "wb-input";
  codeInput.setAttribute("data-proof", "code");
  codeRow.append(codeInput, fillCode);
  codeField.append(codeRow);
  picks.rows = 3;
  picks.maxLength = 2000;
  picks.placeholder = "例如 3、1、5-8";
  name.maxLength = NAME_LIMIT;
  name.value = Array.from(row.name).slice(0, 17).join("") + " · 客选";
  const count = make("p");
  const apply = button("apply", "另存为新清单", true);
  reply.append(make("p", "按客户给出的顺序选图。重复编号只保留第一次，原清单和当前勾选不变。"),
    codeField, field("图片编号", "picks", picks), count,
    field("新清单名称", "name", name), apply);
  const note = make("p", "", "hj-proof__status");
  note.setAttribute("role", "status");
  dialog.append(header, tabs, book, reply, note);
  host.append(dialog);
  let pages = [], page = 0, url = "", operation = null, disposed = false;
  const oversized = row.refs.length > MAX_PROOF_ITEMS;
  const getCode = () => proofCode(projectId, row.refs);
  const status = text => { note.textContent = text; };
  function revoke() {
    if (url) URL.revokeObjectURL(url);
    url = "";
    image.removeAttribute("src");
  }
  function show(index) {
    revoke();
    page = index;
    preview.hidden = pagesNav.hidden = !pages.length;
    save.disabled = !pages.length || !!operation;
    if (!pages.length) return;
    previous.disabled = page === 0;
    next.disabled = page === pages.length - 1;
    pageLabel.textContent = `${page + 1} / ${pages.length}`;
    image.alt = `选片册第 ${page + 1} 页`;
    url = URL.createObjectURL(new Blob([pages[page]], { type: "image/jpeg" }));
    image.src = url;
    preview.scrollTop = 0;
  }
  function reset() {
    pages = [];
    show(0);
    status(oversized ? `每册最多 ${MAX_PROOF_ITEMS} 张，请先分组保存清单。` : "");
  }
  function dismiss() {
    if (disposed) return;
    disposed = true;
    operation?.abort();
    pages = [];
    revoke();
    dialog.close();
    dialog.remove();
    onClose();
  }
  function mode(isReply) {
    book.hidden = isReply;
    reply.hidden = !isReply;
    design.setAttribute("aria-pressed", String(!isReply));
    feedback.setAttribute("aria-pressed", String(isReply));
    status(oversized ? `每册最多 ${MAX_PROOF_ITEMS} 张，请先分组保存清单。` : "");
    if (isReply) codeInput.focus();
  }
  function lock(busy, cancellable = false) {
    for (const el of [title, layout, design, feedback, codeInput, picks, name]) el.disabled = busy;
    build.disabled = apply.disabled = copySummary.disabled = fillCode.disabled = busy || oversized;
    save.disabled = busy || !pages.length;
    stop.hidden = !(busy && cancellable);
    build.hidden = !stop.hidden;
  }
  function run(fn, cancellable = false) {
    return async () => {
      if (operation || disposed) return;
      operation = new AbortController();
      lock(true, cancellable);
      try { await fn(operation.signal); }
      catch (error) { status(operation.signal.aborted ? "已停止生成。" : error.message || "操作失败，请重试。"); }
      finally { operation = null; lock(false); }
    };
  }
  async function resolve(refs) {
    const result = await send("resolve-gallery-list", { projectId, refs });
    if (result?.error) throw new Error(result.error);
    if (!Array.isArray(result?.items) || result.items.length !== refs.length || result.skipped) {
      throw new Error("清单中的素材已缺失或变更。请核对原清单，系统不会自动补位。");
    }
    return result.items;
  }

  build.onclick = run(async signal => {
    reset();
    status("正在核对清单…");
    const items = await resolve(row.refs);
    signal.throwIfAborted();
    const id = await getCode();
    const rendered = await renderProofPages({
      document, items, code: id, title: title.value, perPage: Number(layout.value), signal,
      read: item => send("load-gallery-original", { item }),
      progress: (n, total) => status(`正在排版第 ${n} / ${total} 张…`)
    });
    signal.throwIfAborted();
    pages = rendered;
    show(0);
    status(`册号 ${id} · ${pages.length} 页。请核对后保存。`);
  }, true);
  save.onclick = run(async signal => {
    const id = await getCode();
    const bytes = new Uint8Array(await buildProofPdf(pages).arrayBuffer());
    signal.throwIfAborted();
    status("请选择 PDF 保存位置…");
    const result = await send("save-gallery-proof", { code: id, bytes, projectId });
    if (result?.status === "cancelled") return status("已取消保存，可重新选择位置。");
    if (result?.status !== "saved") throw new Error(result?.error || "PDF 未保存，请确认桌面导出功能已启用。");
    status(`已保存 PDF · 册号 ${id}。请让客户回复册号和图片编号。`);
  });
  copySummary.onclick = run(async signal => {
    const id = await getCode();
    signal.throwIfAborted();
    const text = buildProofShareMessage(title.value, id, row.refs.length);
    if (!navigator?.clipboard?.writeText) {
      throw new Error(`当前环境不支持剪贴板写入，册号为 ${id}。`);
    }
    await navigator.clipboard.writeText(text);
    status(`已复制选片话术（册号 ${id}），可直接发给客户。`);
  });
  fillCode.onclick = run(async signal => {
    const id = await getCode();
    signal.throwIfAborted();
    codeInput.value = id;
    status(`已填入当前清单册号 ${id}，请输入客户回复的图片编号。`);
    picks.focus();
  });
  picks.oninput = () => {
    status("");
    try {
      const numbers = parsePicks(picks.value, row.refs.length);
      const rawTotal = countRawPickNumbers(picks.value);
      const dupCount = Math.max(0, rawTotal - numbers.length);
      const dupHint = dupCount > 0 ? `（已自动去重 ${dupCount} 项）` : "";
      count.textContent = `已选 ${numbers.length} 张${dupHint} · ` + numbers.join("、");
    } catch (error) { count.textContent = picks.value.trim() ? error.message : ""; }
  };
  apply.onclick = run(async signal => {
    if (codeInput.value.normalize("NFKC").trim().toUpperCase() !== await getCode()) {
      throw new Error("册号与当前清单不一致，请核对 PDF 和原清单。");
    }
    signal.throwIfAborted();
    const numbers = parsePicks(picks.value, row.refs.length);
    const refs = numbers.map(n => row.refs[n - 1]);
    status("正在核对回选图片…");
    const items = await resolve(refs);
    signal.throwIfAborted();
    savePicks(name.value, items);
    dismiss();
  });
  previous.onclick = () => show(page - 1);
  next.onclick = () => show(page + 1);
  zoom.onclick = () => {
    const enlarged = preview.classList.toggle("is-zoomed");
    zoom.textContent = enlarged ? "适应窗口" : "放大";
  };
  title.oninput = layout.onchange = reset;
  design.onclick = () => mode(false);
  feedback.onclick = () => mode(true);
  stop.onclick = () => {
    operation?.abort();
    status("正在停止，将在当前图片读取结束后释放预览。");
  };
  close.onclick = dismiss;
  dialog.addEventListener("cancel", event => { event.preventDefault(); dismiss(); });
  mode(false);
  reset();
  lock(false);
  dialog.showModal();
  return dismiss;
}
