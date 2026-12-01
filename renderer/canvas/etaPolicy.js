(() => {
  "use strict";

  function computeEta(stats) {
    const completed = Number(stats?.completed);
    const totalDurationMs = Number(stats?.totalDurationMs);
    if (!Number.isFinite(completed) || completed < 3 || !Number.isFinite(totalDurationMs) || totalDurationMs < 0) return null;
    return { etaMs: totalDurationMs / completed, source: "today-avg" };
  }

  function formatEta(milliseconds) {
    // [FIX] 传入 null/undefined/NaN 时 `Math.max(0, NaN)` 得到 NaN，界面会显示「~NaN:NaN」。
    const value = Number(milliseconds);
    const total = Number.isFinite(value) ? Math.max(0, Math.round(value / 1000)) : 0;
    const minutes = Math.floor(total / 60);
    const seconds = String(total % 60).padStart(2, "0");
    return `~${String(minutes).padStart(2, "0")}:${seconds}`;
  }

  function etaVerdict(elapsedMs, etaMs) {
    const elapsed = Number(elapsedMs);
    const eta = Number(etaMs);
    return Number.isFinite(elapsed) && Number.isFinite(eta) && eta > 0 && elapsed > eta * 1.5 ? "slow" : "normal";
  }

  const api = { computeEta, formatEta, etaVerdict };
  globalThis.__jsbEta = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
