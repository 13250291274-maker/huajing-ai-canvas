import { resolveCanvasEngine } from "./canvasEnginePolicy.mjs";

const gate = globalThis.__jsbCoreWriteGate;
if (!gate || typeof gate.withPortableWritePermit !== "function" || !gate.ready) {
  const fallback = document.getElementById("root");
  if (fallback) fallback.innerHTML = "<div class=\"entry-fallback\" role=\"alert\"><strong>画布写入保护未能启动</strong><span>为保护本机资料，本次已暂停打开画布。请重启程序后重试。</span></div>";
} else {
  await gate.ready;
  globalThis.__jsbCoreWriteGateStartup = gate.getStatus();
  const canvasEngine = resolveCanvasEngine({
    search: globalThis.location?.search || "",
    storage: (() => {
      try { return globalThis.localStorage; } catch { return null; }
    })()
  });
  globalThis.huajingCanvasEngine = canvasEngine;
  if (canvasEngine === "next") {
    if (typeof document !== "undefined" && document.head && !document.getElementById("huajing-canvas-next-css")) {
      const link = document.createElement("link");
      link.id = "huajing-canvas-next-css";
      link.rel = "stylesheet";
      link.href = "./assets/canvas-next.css";
      document.head.appendChild(link);
    }
    await import("../assets/canvas-next.js");
  } else {
    await import("../assets/index-DW_kZ87Q.js");
  }
  await import("./bootstrap.mjs");
  if (gate.getStatus().locked) {
    const workbench = globalThis.__jsbCanvasWorkbenchUI;
    if (workbench?.open) await workbench.open();
    workbench?.navigate?.("backup");
  }
}
