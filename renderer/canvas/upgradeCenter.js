"use strict";
(() => {
  if (globalThis.__jsbUpgradeCenterLoaded) return;
  globalThis.__jsbUpgradeCenterLoaded = true;
  const mirrors = ["https://www.chatopens.ai/", "https://www.chatopens.com/", "https://www.chatopens.net/", "https://www.chatopens.vip/"];
  const css = `#jsb-upgrade-center{position:fixed;z-index:2147483647;right:18px;bottom:18px;font:13px/1.4 system-ui,sans-serif;color:#eef2ff}#jsb-uc-trigger{border:0;border-radius:999px;padding:10px 14px;background:linear-gradient(135deg,#635bff,#8b5cf6);color:white;box-shadow:0 8px 28px #0005;cursor:pointer;font-weight:700}#jsb-uc-panel{display:none;width:320px;margin-bottom:10px;padding:14px;border:1px solid #ffffff26;border-radius:16px;background:#111827f2;backdrop-filter:blur(14px);box-shadow:0 18px 60px #0008}#jsb-uc-panel.open{display:block}#jsb-uc-panel h3{margin:0 0 10px;font-size:15px}#jsb-uc-panel button{display:block;width:100%;margin:6px 0;padding:9px;border:1px solid #ffffff20;border-radius:9px;background:#1f2937;color:#f9fafb;text-align:left;cursor:pointer}#jsb-uc-panel button:hover{background:#374151}#jsb-uc-status{margin:8px 0;color:#a7f3d0;font-size:12px;white-space:pre-line}`;
  const make=(tag,attrs={},text)=>{const n=document.createElement(tag);Object.entries(attrs).forEach(([k,v])=>n.setAttribute(k,v));if(text)n.textContent=text;return n;};
  const download=(name,data)=>{const a=make("a",{download:name,href:URL.createObjectURL(new Blob([data],{type:"application/json"}))});a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
  // 运行态数据不属于「设置」：导出/导入都会带上它们会把队列、任务监控、诊断日志一起覆盖，
  // 跨设备或跨版本恢复时极易把应用搞成不可预期状态。这里统一按前缀过滤。
  const RUNTIME_KEY_PREFIXES = ["jsbScheduler", "activeTask", "jsbDiagLog", "rateLimitPausedUntil", "manualQueuePaused", "jsbPromptEnhancerSession", "jsbActivePromptEnhancement"];
  const isRuntimeKey = (key) => RUNTIME_KEY_PREFIXES.some((prefix) => String(key).startsWith(prefix));
  const pickSettings = (data) => Object.fromEntries(Object.entries(data || {}).filter(([key]) => !isRuntimeKey(key)));
  async function exportSettings(){
    try{
      const data=pickSettings(await chrome.storage.local.get(null));
      download(`jsb-settings-${new Date().toISOString().slice(0,10)}.json`,JSON.stringify({format:"jsb-settings",version:2,exportedAt:new Date().toISOString(),data},null,2));
    }catch(e){alert(`导出失败：${e?.message || e}`);}
  }
  function importSettings(){const input=make("input",{type:"file",accept:"application/json"});input.onchange=async()=>{try{const file=input.files?.[0];if(!file)return;const parsed=JSON.parse(await file.text());
    // [FIX] 旧实现只校验 format/data 真值：任意 JSON 都能整包写回 storage.local，
    // 会把队列快照、任务监控等运行态数据一起覆盖，也可能写入非法选择器配置。
    if(!parsed||parsed.format!=="jsb-settings"||!parsed.data)throw new Error("格式不兼容");
    if(typeof parsed.data!=="object"||Array.isArray(parsed.data))throw new Error("设置内容必须是一个对象");
    const safe=pickSettings(parsed.data);
    if(!Object.keys(safe).length)throw new Error("文件里没有可导入的设置项");
    await chrome.storage.local.set(safe);alert(`设置已导入（${Object.keys(safe).length} 项，已跳过运行态数据），刷新页面后生效`);}catch(e){alert(`导入失败：${e.message}`)}};input.click();}
  const health=()=>`运行自检：${typeof chrome?.storage?.local?.get==="function"?"存储✓":"存储✗"}  ${document.querySelector("textarea,[contenteditable=true],input")?"输入框✓":"输入框待加载"}\n页面：${location.hostname}\n快捷键：Ctrl/⌘ + Shift + K`;
  function mount(){if(!document.body)return;const style=make("style");style.textContent=css;document.head.append(style);const root=make("div",{id:"jsb-upgrade-center"}),panel=make("div",{id:"jsb-uc-panel"});panel.append(make("h3",{},"杰视帮 · 升级中心"));panel.append(make("div",{id:"jsb-uc-status"},health()));[["切换到下一个镜像",()=>{const i=mirrors.findIndex(x=>location.origin===new URL(x).origin);location.href=mirrors[(i+1+mirrors.length)%mirrors.length]}],["导出全部设置",exportSettings],["导入设置文件",importSettings],["刷新页面",()=>location.reload()]].forEach(([label,fn])=>{const b=make("button",{},label);b.onclick=fn;panel.append(b)});const trigger=make("button",{id:"jsb-uc-trigger",title:"快捷键 Ctrl/⌘+Shift+K"},"✦ 升级中心");trigger.onclick=()=>panel.classList.toggle("open");root.append(panel,trigger);document.body.append(root);addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==="k"){e.preventDefault();panel.classList.toggle("open");}});}
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",mount,{once:true});else mount();
})();
