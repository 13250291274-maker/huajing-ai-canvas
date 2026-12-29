/**
 * 画布内核绞杀者（Strangler-Fig）切换策略（P4 / 4.0.0-beta.2）。
 *
 * 支持在保留原有稳定画布内核（legacy）的前提下，通过 URL 参数 `?canvasEngine=next`
 * 或本地持久化设置切换至 4.0 源码化新内核（next），两套内核读写同一份 `gpt-node-canvas` v20 库。
 */

export const CANVAS_ENGINE_STORAGE_KEY = "huajing.canvasEngine";
export const VALID_CANVAS_ENGINES = Object.freeze(["legacy", "next"]);

export function normalizeCanvasEngine(value) {
  return String(value || "").trim().toLowerCase() === "next" ? "next" : "legacy";
}

export function resolveCanvasEngine({ search = "", storage = null } = {}) {
  try {
    if (typeof search === "string" && search.trim()) {
      const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
      const queryValue = params.get("canvasEngine");
      if (queryValue !== null && queryValue !== "") {
        return normalizeCanvasEngine(queryValue);
      }
    }
  } catch {
    // 忽略格式异常的查询串，回退本地持久化设置
  }

  try {
    const stored = storage?.getItem?.(CANVAS_ENGINE_STORAGE_KEY);
    if (stored) return normalizeCanvasEngine(stored);
  } catch {
    // 存储不可用时保守使用稳定内核
  }

  return "legacy";
}

export function persistCanvasEngine(engine, storage = null) {
  const normalized = normalizeCanvasEngine(engine);
  try {
    storage?.setItem?.(CANVAS_ENGINE_STORAGE_KEY, normalized);
  } catch {
    // 忽略受限存储写入失败
  }
  return normalized;
}
