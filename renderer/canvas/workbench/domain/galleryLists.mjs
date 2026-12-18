// Local snapshots are ordered references only. Never serialize gallery cards or image data.
const MAX_LISTS = 20;
const MAX_ITEMS = 1000;
export const MATCH_LIMIT = 500;
export const NAME_LIMIT = 40;
const validId = value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 512;

function cleanName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > NAME_LIMIT) throw new Error(`请输入 1–${NAME_LIMIT} 个字符作为清单名称。`);
  return name;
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
  function save(value, items) {
    const name = cleanName(value);
    const rows = read();
    if (rows.some(row => row.name === name)) throw new Error("清单已存在，请换一个名称。");
    if (rows.length >= MAX_LISTS) throw new Error(`每个画布可保存 ${MAX_LISTS} 份清单，请先删除不用的清单。`);
    return write([{ name, refs: selectionReferences(projectId, items) }, ...rows]);
  }
  function remove(row) {
    const rows = read();
    const index = rows.findIndex(candidate => candidate.name === row.name);
    if (index < 0 || JSON.stringify(rows[index].refs) !== JSON.stringify(row.refs)) {
      throw new Error("清单已变更，请重新打开本机清单。");
    }
    rows.splice(index, 1);
    return write(rows);
  }
  return { read, save, remove };
}
