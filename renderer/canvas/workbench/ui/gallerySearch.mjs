// HTML date inputs represent local calendar days. A day can be 23 or 25 hours.
export function localDay(value) {
  if (value == null || value === "") return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = n => String(n).padStart(2, "0");
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
}

export function dayRange(start, end) {
  if (start && end && start > end) throw new Error("结束日期不能早于起始日期。");
  const range = {};
  if (start) range.dateFrom = new Date(start + "T00:00:00").getTime();
  if (end) {
    const next = new Date(end + "T00:00:00");
    next.setDate(next.getDate() + 1);
    range.dateTo = next.getTime() - 1;
  }
  return range;
}

export function createGallerySearch({ document, query, batchSelect, onSearch, resultCount, favoriteCount, filter }) {
  const make = (tag, label, cls = "") => {
    const node = document.createElement(tag);
    node.className = cls;
    if (label) node.textContent = label;
    return node;
  };
  const input = (type, key, label, value) => {
    const node = make("input", "", "wb-input");
    node.type = type;
    node.value = value || "";
    node.setAttribute("aria-label", label);
    node.setAttribute("data-gallery-search", key);
    return node;
  };
  const form = make("form", "", "hj-gallery__search");
  form.setAttribute("role", "search");
  form.setAttribute("aria-label", "搜索画廊");
  const search = input("search", "text", "搜索名称、标签、提示词或编号", query.searchText);
  search.placeholder = "搜名称、标签、提示词或编号，空格分词";
  search.maxLength = 200;
  search.autocomplete = "off";
  const ratio = make("select", "", "wb-input");
  ratio.setAttribute("aria-label", "生成比例");
  ratio.setAttribute("data-gallery-search", "ratio");
  for (const value of ["", "1:1", "3:4", "4:3", "2:3", "3:2", "9:16", "16:9", "4:5", "5:4", "21:9"]) {
    const option = make("option", value || "全部比例");
    option.value = value;
    ratio.append(option);
  }
  ratio.value = query.aspectRatio || "";
  const provider = make("select", "", "wb-input");
  provider.setAttribute("aria-label", "生图通道");
  provider.setAttribute("data-gallery-search", "provider");
  for (const [value, label] of [
    ["", "全部通道"],
    ["chatopens", "ChatOpens"],
    ["chatopensWork", "ChatOpens 工作版"],
    ["gemini", "Gemini 网页"],
    ["chatgpt", "ChatGPT 网页"]
  ]) {
    const option = make("option", label);
    option.value = value;
    provider.append(option);
  }
  provider.value = query.providerId || "";
  const start = input("date", "from", "起始日期", localDay(query.dateFrom));
  const end = input("date", "to", "结束日期", localDay(query.dateTo));
  const dates = make("details", "", "hj-gallery__dates");
  dates.open = Boolean(start.value || end.value);
  const range = make("div", "", "hj-gallery__date-range");
  range.append(start, make("span", "至"), end);
  dates.append(make("summary", "按日期"), range);
  dates.title = "项目结果按生成日期，收藏按收藏日期";
  const submit = make("button", "搜索", "hj-gallery__button hj-gallery__button--primary");
  submit.type = "submit";
  submit.setAttribute("data-action", "search-gallery");
  const reset = make("button", "重置", "hj-gallery__button");
  reset.type = "button";
  reset.setAttribute("data-action", "reset-gallery-search");
  const status = make("span", "", "hj-gallery__search-status");
  status.setAttribute("role", "status");
  status.textContent = [
    filter !== "favorites" && `项目结果 ${resultCount} 项`,
    filter !== "results" && `收藏 ${favoriteCount} 项`
  ].filter(Boolean).join(" · ");
  // A typed keyword or date may not yet describe the records on screen.
  const values = () => JSON.stringify([search.value.trim(), batchSelect.value, ratio.value, provider.value, start.value, end.value]);
  const applied = values();
  const markDirty = () => form.setAttribute("data-unapplied", String(values() !== applied));
  form.addEventListener("input", markDirty);
  form.addEventListener("change", markDirty);
  let pending = false;
  async function apply(clear = false) {
    if (pending) return;
    pending = true;
    const controls = [search, batchSelect, ratio, provider, start, end, submit, reset];
    try {
      const next = {};
      if (!clear) {
        if (search.value.trim()) next.searchText = search.value.trim();
        if (batchSelect.value !== "all") next.batchTag = batchSelect.value;
        if (ratio.value) next.aspectRatio = ratio.value;
        if (provider.value) next.providerId = provider.value;
        Object.assign(next, dayRange(start.value, end.value));
      }
      controls.forEach(control => { control.disabled = true; });
      status.textContent = "搜索中…";
      await onSearch(next);
    } catch (error) {
      status.textContent = (error.message || "搜索失败。") + " 仍显示上次结果。";
    } finally {
      pending = false;
      controls.forEach(control => { control.disabled = false; });
    }
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    return apply();
  });
  batchSelect.addEventListener("change", () => apply());
  ratio.addEventListener("change", () => apply());
  provider.addEventListener("change", () => apply());
  reset.addEventListener("click", () => apply(true));
  form.append(search, batchSelect, ratio, provider, dates, submit, reset, status);
  return form;
}
