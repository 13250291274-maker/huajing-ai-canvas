const phaseNames = {
  preparing: "准备导出", reading: "读取原图", writing: "写入文件", verifying: "校验文件",
  completed: "导出完成", "completed-partial": "已完成，部分图片已跳过", failed: "导出失败",
  cancelled: "已取消", "cancelled-partial": "已取消", rejected: "未能导出", finished: "处理结束"
};

function node(document, tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function formatBytes(bytes = 0) {
  if (bytes < 1024) return bytes + " B";
  const unit = Math.min(3, Math.floor(Math.log2(bytes) / 10));
  return (bytes / 1024 ** unit).toFixed(1) + " " + ["B", "KiB", "MiB", "GiB"][unit];
}

export function newExportDraft() {
  return { outputName: "画境成品", mode: "directory", includePrompts: false, missingPolicy: "block", naming: "original", start: "1" };
}

export function createExportControls(document, draft, onChange) {
  const fields = node(document, "div", undefined, "wb-export-fields");
  const labels = new Map();
  function field(key, title, choices) {
    const label = node(document, "label", undefined, "wb-export-field");
    const control = node(document, choices ? "select" : "input", undefined, "wb-input");
    control.setAttribute("data-export-field", key);
    if (choices) {
      for (const [value, text] of choices) {
        const option = node(document, "option", text);
        option.value = value;
        control.append(option);
      }
    } else control.type = "text";
    control.value = draft[key];
    control.addEventListener(choices ? "change" : "input", () => {
      draft[key] = control.value;
      updateNaming();
      onChange();
    });
    label.append(node(document, "span", title), control);
    fields.append(label);
    labels.set(key, label);
    return control;
  }
  const name = field("outputName", "成品文件夹名称");
  name.setAttribute("data-export-name", "");
  name.maxLength = 96;
  const mode = field("mode", "保存格式", [["directory", "原图文件夹"], ["zip", "ZIP · 自动分卷"]]);
  const naming = field("naming", "图片命名", [["original", "沿用原文件名"], ["serial", "成品名称 + 编号"]]);
  const start = field("start", "起始编号");
  start.type = "number";
  start.min = "1";
  start.max = "999999";
  const missing = field("missingPolicy", "原图缺失时", [["block", "停止导出"], ["skip", "跳过并记入清单"]]);
  const label = node(document, "label", undefined, "wb-export-option");
  const prompts = node(document, "input");
  prompts.type = "checkbox";
  prompts.checked = draft.includePrompts;
  prompts.setAttribute("data-export-field", "includePrompts");
  prompts.addEventListener("change", () => {
    draft.includePrompts = prompts.checked;
    onChange();
  });
  label.append(prompts, node(document, "span", "另存提示词 CSV"));
  const hint = node(document, "p", undefined, "wb-export-hint");
  fields.append(label, hint);

  function updateNaming() {
    const numbered = naming.value === "serial";
    labels.get("start").hidden = !numbered;
    hint.textContent = numbered
      ? "按勾选顺序连续编号，跳过的图片不占号。仅重命名导出副本。"
      : "保留原图格式，重名文件自动添加后缀。";
  }
  updateNaming();
  return {
    fields,
    read() {
      const outputName = name.value.trim();
      if (!outputName) throw new Error("请填写成品文件夹名称。");
      const options = { outputName, mode: mode.value, missingPolicy: missing.value, includePrompts: prompts.checked === true };
      if (naming.value === "serial") {
        const n = Number(start.value);
        if (!Number.isInteger(n) || n < 1 || n > 999999) throw new Error("起始编号必须是 1 至 999999 的整数。");
        options.serialStart = n;
      }
      return options;
    }
  };
}

export function renderExportFiles(document, section, plan, titles) {
  const rows = plan.items || [];
  const count = plan.itemCount ?? rows.length;
  const mode = plan.mode === "zip" ? `ZIP · ${plan.volumes?.length || 0} 卷` : "文件夹";
  const missing = plan.missing || [];
  const line = (text, warning = false) => section.append(node(document, "p", text, warning ? "wb-export-warning" : "wb-export-hint"));
  line([plan.outputName, mode, count + " 张", formatBytes(plan.totalBytes), plan.includePrompts ? "另含 prompts.csv" : "不含提示词"].filter(Boolean).join(" · "));
  for (const error of plan.errors || []) line(error.message || String(error), true);
  if (plan.fallbackReason) line(plan.fallbackReason, true);
  if (missing.length) {
    line(`缺失 ${missing.length} 张，${plan.missingPolicy === "skip" ? "将跳过并记入清单。" : "请补齐原图，或在导出设置中选择跳过。"}`, true);
  }
  if (!count) line("没有可导出的图片，请重新选择。", true);
  if (!rows.length && !missing.length) return;
  const files = node(document, "ol", undefined, "wb-export-files");
  files.setAttribute("aria-label", "原图与导出文件对应关系");
  // Keep large previews bounded. Missing entries are shown first.
  const entries = [...missing, ...rows];
  const more = node(document, "button", "查看更多", "wb-button wb-button--quiet");
  more.type = "button";
  let offset = 0;
  function appendPage() {
    for (const item of entries.slice(offset, offset + 50)) {
      const row = node(document, "li");
      const source = titles.get(item.assetId) || item.assetId;
      const volume = plan.volumes?.[item.volumeIndex]?.fileName;
      const path = [volume, item.relativePath || item.fileName].filter(Boolean).join(" / ");
      const skipped = offset < missing.length;
      row.append(node(document, "span", source), node(document, "span", skipped ? item.reason : path, skipped ? "wb-export-warning" : ""),
        node(document, "span", skipped ? "缺失" : formatBytes(item.size)));
      files.append(row);
      offset++;
    }
    more.hidden = offset >= entries.length;
    more.textContent = `查看更多（${offset}/${entries.length}）`;
  }
  more.addEventListener("click", appendPage);
  appendPage();
  section.append(files, more);
}

export function progressText(progress) {
  const files = `${progress.completedItems || 0}/${progress.totalItems || 0} 张`;
  const size = progress.totalBytes ? formatBytes(progress.completedBytes) + " / " + formatBytes(progress.totalBytes) : "";
  return [phaseNames[progress.phase] || "处理中", files, size, progress.error].filter(Boolean).join(" · ");
}
