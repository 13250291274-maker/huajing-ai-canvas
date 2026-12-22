// Local snapshots are ordered references only. Never serialize gallery cards or image data.
const MAX_LISTS = 20;
const MAX_ITEMS = 1000;
const MAX_IMPORT_CHARS = 2 * 1024 * 1024;
export const MATCH_LIMIT = 500;
export const NAME_LIMIT = 40;
export const LIST_EXPORT_FORMAT = "huajing-gallery-list";
export const LIST_EXPORT_VERSION = 1;
const validId = value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 512;

function cleanName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > NAME_LIMIT) throw new Error(`请输入 1–${NAME_LIMIT} 个字符作为清单名称。`);
  return name;
}

function uniqueImportName(baseName, existingNames) {
  if (!existingNames.has(baseName)) return baseName;
  const trimTo = (text, maxLen) => Array.from(text).slice(0, maxLen).join("").trim();
  const baseChars = Array.from(baseName);
  const firstSuffix = " (导入)";
  const firstCandidate = trimTo(baseChars.slice(0, Math.max(1, NAME_LIMIT - Array.from(firstSuffix).length)).join(""), NAME_LIMIT) + firstSuffix;
  if (!existingNames.has(firstCandidate)) return firstCandidate;
  for (let i = 2; i <= MAX_LISTS + 5; i++) {
    const suffix = ` (${i})`;
    const candidate = trimTo(baseChars.slice(0, Math.max(1, NAME_LIMIT - Array.from(suffix).length)).join(""), NAME_LIMIT) + suffix;
    if (!existingNames.has(candidate)) return candidate;
  }
  throw new Error("清单已存在，请换一个名称。");
}

export function selectionReferences(projectId, items) {
  if (!validId(projectId)) throw new Error("请先打开画布。");
  if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) {
    throw new Error(`每份清单可保存 1–${MAX_ITEMS} 项，请分组保存。`);
  }
  const seen = new Set();
  return items.map(item => {
    const { origin, assetId } = item || {};
    if (!validId(assetId)) throw new Error("清单中的素材编号无效。");
    let ref;
    if (origin === "project-result" && item.projectId === projectId && validId(item.resultId)) {
      ref = { origin, projectId, resultId: item.resultId, assetId };
    } else if (origin === "favorite" && validId(item.id)) {
      ref = { origin, id: item.id, assetId };
    } else throw new Error("清单包含无效记录或其他画布的结果。");
    const key = JSON.stringify([origin, ref.resultId || ref.id]);
    if (seen.has(key)) throw new Error("清单中的记录重复。");
    seen.add(key);
    return ref;
  });
}

export function serializeGalleryList(projectId, row) {
  if (!validId(projectId)) throw new Error("请先打开画布。");
  const name = cleanName(row?.name);
  const refs = selectionReferences(projectId, row?.refs);
  return JSON.stringify({
    format: LIST_EXPORT_FORMAT,
    version: LIST_EXPORT_VERSION,
    projectId,
    name,
    refs
  }, null, 2);
}

export function parseGalleryListImport(rawText, projectId) {
  if (!validId(projectId)) throw new Error("请先打开画布。");
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("导入文件为空，请选择有效的选图清单 JSON。");
  }
  if (rawText.length > MAX_IMPORT_CHARS) {
    throw new Error("清单文件过大，请确认选择的是选图清单 JSON。");
  }
  let parsed;
  try { parsed = JSON.parse(rawText); }
  catch { throw new Error("清单文件不是有效的 JSON 格式。"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("清单文件结构无效。");
  }
  if (parsed.format !== LIST_EXPORT_FORMAT || parsed.version !== LIST_EXPORT_VERSION) {
    throw new Error("不支持的清单文件格式或版本。");
  }
  if (!validId(parsed.projectId) || parsed.projectId !== projectId) {
    throw new Error("该清单属于其他画布，请先切换到对应画布再导入。");
  }
  const name = cleanName(parsed.name);
  const refs = selectionReferences(projectId, parsed.refs);
  return { name, refs };
}

export function createGalleryLists(projectId, storage) {
  if (!validId(projectId)) throw new Error("请先打开画布。");
  const key = "huajing.gallery.lists.v1." + projectId;
  function read() {
    let raw;
    try { raw = (storage ?? globalThis.localStorage).getItem(key); }
    catch { throw new Error("无法读取本机存储，仍可临时选图。"); }
    if (raw === null) return [];
    try {
      const rows = JSON.parse(raw);
      if (!Array.isArray(rows) || rows.length > MAX_LISTS) throw new Error();
      const names = new Set();
      return rows.map(row => {
        const name = cleanName(row.name);
        if (names.has(name)) throw new Error();
        names.add(name);
        return { name, refs: selectionReferences(projectId, row.refs) };
      });
    } catch {
      throw new Error("本机清单格式异常，已保留原数据，暂停写入。");
    }
  }
  function write(rows) {
    try {
      const target = storage ?? globalThis.localStorage;
      if (rows.length) target.setItem(key, JSON.stringify(rows));
      else target.removeItem(key);
    } catch {
      throw new Error("写入失败，请检查本机存储空间和权限。原清单未更改。");
    }
    return rows;
  }
  function findRowIndex(rows, row) {
    const index = rows.findIndex(candidate => candidate.name === row?.name);
    if (index < 0 || JSON.stringify(rows[index].refs) !== JSON.stringify(row?.refs)) {
      throw new Error("清单已变更，请重新打开本机清单。");
    }
    return index;
  }
  function save(value, items) {
    const name = cleanName(value);
    const rows = read();
    if (rows.some(row => row.name === name)) throw new Error("清单已存在，请换一个名称。");
    if (rows.length >= MAX_LISTS) throw new Error(`每个画布可保存 ${MAX_LISTS} 份清单，请先删除不用的清单。`);
    return write([{ name, refs: selectionReferences(projectId, items) }, ...rows]);
  }
  function update(row, items) {
    const rows = read();
    const index = findRowIndex(rows, row);
    const refs = selectionReferences(projectId, items);
    rows[index] = { name: rows[index].name, refs };
    return write(rows);
  }
  function rename(row, nextName) {
    const name = cleanName(nextName);
    const rows = read();
    const index = findRowIndex(rows, row);
    if (name === rows[index].name) throw new Error("新名称与当前清单名称相同。");
    if (rows.some((candidate, i) => i !== index && candidate.name === name)) {
      throw new Error("清单已存在，请换一个名称。");
    }
    rows[index] = { name, refs: rows[index].refs };
    return write(rows);
  }
  function remove(row) {
    const rows = read();
    const index = findRowIndex(rows, row);
    rows.splice(index, 1);
    return write(rows);
  }
  function importList(rawText, options = {}) {
    const parsed = parseGalleryListImport(rawText, projectId);
    const rows = read();
    if (rows.length >= MAX_LISTS) throw new Error(`每个画布可保存 ${MAX_LISTS} 份清单，请先删除不用的清单。`);
    const existing = new Set(rows.map(r => r.name));
    let finalName = parsed.name;
    if (existing.has(finalName)) {
      if (options.autoRename === false) throw new Error("清单已存在，请换一个名称。");
      finalName = uniqueImportName(finalName, existing);
    }
    const nextRows = write([{ name: finalName, refs: parsed.refs }, ...rows]);
    return {
      rows: nextRows,
      importedName: finalName,
      renamed: finalName !== parsed.name,
      count: parsed.refs.length
    };
  }
  return { read, save, update, rename, remove, importList };
}
