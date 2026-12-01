const gate = globalThis.__jsbCoreWriteGate;
if (!gate || typeof gate.withPortableWritePermit !== "function" || !gate.ready) {
  const fallback = document.getElementById("root");
  if (fallback) fallback.innerHTML = "<div class=\"entry-fallback\" role=\"alert\"><strong>画布写入保护未能启动</strong><span>为保护本机资料，本次已暂停打开画布。请重启程序后重试。</span></div>";
} else {
  await gate.ready;
  globalThis.__jsbCoreWriteGateStartup = gate.getStatus();
  await import("../assets/index-DW_kZ87Q.js");
  await import("./bootstrap.mjs");
  if (gate.getStatus().locked) {
    const workbench = globalThis.__jsbCanvasWorkbenchUI;
    if (workbench?.open) await workbench.open();
    workbench?.navigate?.("backup");
  }
}
