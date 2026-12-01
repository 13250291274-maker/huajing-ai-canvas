const DEFAULT_KEY = "huajing.results-gallery.preferences";

const DEFAULT_PREFERENCES = Object.freeze({
  version: 1,
  newGalleryEnabled: true,
  theme: "dark",
  density: "comfortable",
  sidebarCollapsed: false,
  detailsVisible: true
});

function defaults() {
  return { ...DEFAULT_PREFERENCES };
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function normalizePreferences(record) {
  const preferences = defaults();
  let recovered = false;

  for (const field of ["newGalleryEnabled", "sidebarCollapsed", "detailsVisible"]) {
    if (typeof record[field] === "boolean") preferences[field] = record[field];
    else if (record[field] !== undefined) recovered = true;
  }
  if (record.theme === "dark" || record.theme === "light") preferences.theme = record.theme;
  else if (record.theme !== undefined) recovered = true;
  if (record.density === "comfortable" || record.density === "compact") preferences.density = record.density;
  else if (record.density !== undefined) recovered = true;

  return { preferences, recovered };
}

export function createGalleryPreferences({ storage, key = DEFAULT_KEY } = {}) {
  const storageKey = typeof key === "string" && key.trim() ? key : DEFAULT_KEY;
  let lastStatus = { operation: "read", status: "default", message: null };

  function get() {
    let raw;
    try {
      const target = resolveStorage(storage);
      if (!target || typeof target.getItem !== "function") throw new Error("存储不可用");
      raw = target.getItem(storageKey);
    } catch {
      lastStatus = { operation: "read", status: "unavailable", message: "无法读取画廊偏好，已使用默认设置。" };
      return defaults();
    }

    if (raw === null || raw === undefined) {
      lastStatus = { operation: "read", status: "default", message: null };
      return defaults();
    }

    let record;
    try {
      if (typeof raw !== "string") throw new Error("格式无效");
      record = JSON.parse(raw);
    } catch {
      lastStatus = { operation: "read", status: "recovered", message: "画廊偏好记录已损坏，已恢复默认设置。" };
      return defaults();
    }

    if (!record || typeof record !== "object" || Array.isArray(record)) {
      lastStatus = { operation: "read", status: "recovered", message: "画廊偏好记录格式无效，已恢复默认设置。" };
      return defaults();
    }
    if (record.version !== 1) {
      lastStatus = { operation: "read", status: "recovered", message: "画廊偏好版本不受支持，已恢复默认设置。" };
      return defaults();
    }

    const normalized = normalizePreferences(record);
    lastStatus = normalized.recovered
      ? { operation: "read", status: "recovered", message: "画廊偏好包含无效值，相关选项已恢复默认。" }
      : { operation: "read", status: "loaded", message: null };
    return normalized.preferences;
  }

  function save(value) {
    try {
      const target = resolveStorage(storage);
      if (!target || typeof target.setItem !== "function") throw new Error("存储不可用");
      target.setItem(storageKey, JSON.stringify(value));
      lastStatus = { operation: "write", status: "saved", message: null };
      return true;
    } catch {
      lastStatus = { operation: "write", status: "unavailable", message: "无法保存画廊偏好，当前设置未保存。" };
      return false;
    }
  }

  function update(patch) {
    const previous = get();
    const input = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const next = normalizePreferences({ ...previous, ...input }).preferences;
    return save(next) ? next : previous;
  }

  function reset() {
    const previous = get();
    const next = defaults();
    return save(next) ? next : previous;
  }

  function getStatus() {
    return { ...lastStatus };
  }

  return { get, update, reset, getStatus };
}
