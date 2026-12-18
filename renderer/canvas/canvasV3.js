(() => {
  "use strict";
  // Limit concurrent DB reads and ensure a shared asset only creates one object URL.
  async function loadUnique(nodes, read) {
    const pending=[...new Map(nodes.filter(n=>["image","result"].includes(n.kind) && n.assetId)
      .map(n=>[n.assetId,n])).values()];
    const values=new Array(pending.length);
    let position=0;
    const worker=async()=>{
      while(position<pending.length) {
        const i=position++;
        values[i]=await read(pending[i]);
      }
    };
    await Promise.all(Array.from({length:Math.min(6,pending.length)},worker));
    return values;
  }

  // A zoomed-out board can report hundreds of dimensions in the same frame.
  // Update the latest graph in one transaction, preserving any intervening manual resize.
  const batches=new Map();
  function queueNaturalSize(projectId,assetId,width,height,layout,write,isCurrent) {
    let pending=batches.get(projectId);
    if(!pending){
      const updates=new Map();
      pending={updates};
      batches.set(projectId,pending);
      setTimeout(async()=>{
        batches.delete(projectId);
        if (!isCurrent())return;
        try {
          await write(projectId,project=>({...project,graph:{...project.graph,
            nodes:project.graph.nodes.map(node=>{
              const size=updates.get(node.assetId);
              if(!size || !["image","result"].includes(node.kind))return node;
              if(node.width && node.height && size.width===node.mediaMeta?.width && size.height===node.mediaMeta?.height)return node;
              return {...node,...(node.width && node.height ? {} : size.layout),
                mediaMeta:{width:size.width,height:size.height,source:"natural",updatedAt:Date.now()}};
            })
          }}));
        } catch (error) {
          console.warn("画布预览尺寸未能保存。",error);
        }
      },120);
    }
    pending.updates.set(assetId,{width,height,layout});
  }

  // The original src is retained for copying, downloading, full-screen viewing and editing.
  const MAX_THUMBS = 96;
  const thumbs = new Map();
  const queue = new Map();
  let decoding = 0;
  // A cancelled task may still resolve after its URL has been requested again.
  // Check identity at each expensive boundary, not just membership in the cache.
  async function decode(source, task) {
    const current = () => thumbs.get(source) === task;
    let bitmap;
    try {
      const file = await (await fetch(source)).blob();
      if (!current() || file.type === "image/gif") return;
      bitmap = await createImageBitmap(file, { resizeWidth: 512, resizeQuality: "medium" });
      if (!current() || bitmap.height > 4096) return;
      const surface = new OffscreenCanvas(bitmap.width, bitmap.height);
      surface.getContext("2d").drawImage(bitmap, 0, 0);
      const blob = await surface.convertToBlob({ type: "image/webp", quality: 0.88 });
      if (current()) {
        task.url = URL.createObjectURL(blob);
        for (const img of task.waiting) applyThumb(img, source, task.url);
      }
    } catch { /* Keep the original when the browser cannot decode or encode. */ }
    finally {
      bitmap?.close();
      task.waiting.clear();
      task.done = true;
    }
  }
  function pump() {
    while (decoding < 2 && queue.size) {
      const [source, task] = queue.entries().next().value;
      queue.delete(source);
      decoding++;
      decode(source, task).finally(() => { decoding--; pump(); });
    }
  }
  function discard(source) {
    const task = thumbs.get(source);
    if (!task) return;
    thumbs.delete(source);
    queue.delete(source);
    task.waiting.clear();
    if (task.url) URL.revokeObjectURL(task.url);
  }

  // Allow only counters and known status labels. Never serialize task keys or free-form log data.
  function diagnosticSummary(payload) {
    const count=list=>Array.isArray(list)?list.length:0;
    const queue=payload?.queue;
    const returns={};
    const outcomes=["success","error","http_error","not_attempted","rejected","not_acknowledged","acknowledged"];
    const stages=["page-fetch","background-fallback","page-stabilize","result-serialization","background-ack",
      "canvas-ack-attempt","project-persist","canvas-ack","result-handler","payload-validation","variant-result",
      "sender-validation","temporary-progress","task-lookup","recovery-scope","run-validation","task-state","scheduler"];
    for(const trace of Array.isArray(payload?.returnTrace)?payload.returnTrace:[]){
      const stage=stages.includes(trace?.stage)?trace.stage:"other";
      const outcome=outcomes.includes(trace?.outcome)?trace.outcome:"other";
      const counts=returns[stage] ||= {};
      counts[outcome]=(counts[outcome] || 0)+1;
    }
    return {schema:1,exportedAt:new Date().toISOString(),
      queue:{waiting:count(queue?.waiting),running:count(queue?.running),
        completed:Number.isSafeInteger(queue?.completedCount) ? queue.completedCount : 0},
      events:count(payload?.entries),failures:count(payload?.failureEntries),returns};
  }

  const visible = new Set();
  const displayWidth = img => img.getBoundingClientRect().width * (window.devicePixelRatio || 1);
  function applyThumb(img, source, url) {
    if (!img.isConnected || !visible.has(img) || img.getAttribute("src") !== source || img.srcset) return;
    const width = displayWidth(img);
    if (width > 0 && width <= 512) img.srcset = url + " 1x";
  }
  function refreshThumbnails() {
    const wanted = new Map();
    const restore = [];
    // Measure the viewport first. Don't alternate layout reads with srcset writes.
    for (const img of visible) {
      if (!img.isConnected) { visible.delete(img); continue; }
      const source = img.getAttribute("src");
      if (!source?.startsWith("blob:")) continue;
      const width = displayWidth(img);
      if (width > 512 || width === 0 || (!thumbs.has(source) && img.srcset)) {
        if (img.srcset) restore.push(img);
        continue;
      }
      if (!img.srcset && (!img.complete || img.naturalWidth <= 640 || img.naturalHeight > img.naturalWidth * 8)) continue;
      if (!wanted.has(source)) wanted.set(source, []);
      wanted.get(source).push(img);
    }
    for (const img of restore) img.removeAttribute("srcset");
    for (const [source, task] of thumbs) {
      task.waiting.clear();
      if (!wanted.has(source) && !task.done) discard(source);
    }
    // Keep visible previews pinned. Overflow images retain their original src.
    const idleSources = [...thumbs.keys()].filter(source => !wanted.has(source));
    for (const [source, images] of wanted) {
      let task = thumbs.get(source);
      if (!task) {
        if (thumbs.size >= MAX_THUMBS && idleSources.length) discard(idleSources.shift());
        if (thumbs.size >= MAX_THUMBS) continue;
        task = { waiting: new Set(), done: false, url: null };
        thumbs.set(source, task);
        queue.set(source, task);
      }
      for (const img of images) {
        if (task.url && img.srcset !== task.url + " 1x") img.srcset = task.url + " 1x";
        else if (!task.done) task.waiting.add(img);
      }
    }
    pump();
  }
  let idle;
  function schedule() {
    clearTimeout(idle);
    idle = setTimeout(refreshThumbnails, 160);
  }
  globalThis.__hjCanvasV3={loadUnique,discard,schedule,queueNaturalSize,diagnosticSummary};
  if(!globalThis.document || !globalThis.IntersectionObserver)return;
  const observer=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries) {
      if(isIntersecting)visible.add(target);
      else visible.delete(target);
    }
    schedule();
  });
  document.addEventListener("load",e=>{
    const img=e.target;
    if(!img.matches?.(".media-node__preview img") || img.srcset)return;
    const previous=img.dataset.hjMediaUrl;
    if(previous!==img.src) {
      img.dataset.hjMediaUrl=img.src;
      observer.observe(img);
    }
    schedule();
  },true);
  window.addEventListener("resize",schedule);
  window.addEventListener("pagehide",()=>{clearTimeout(idle);observer.disconnect();visible.clear();thumbs.forEach((_,url)=>discard(url));});
  // A tap previews the original. Holding Space and dragging stays available to pan.
  let point=null,modal=null;
  const close=()=>{modal?.close();modal?.remove();modal=null;};
  window.addEventListener("keydown",event=>{
    if(event.code!=="Space" || event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
      event.target.closest?.("input,textarea,select,button,[contenteditable=true],dialog,#jsb-workbench"))return;
    const image=document.querySelector(".media-node__preview:hover img");
    if(!image || !image.src.startsWith("blob:"))return;
    point={time:performance.now(),src:image.src};
  });
  window.addEventListener("pointerdown",()=>{point=null;},true);
  window.addEventListener("keyup",event=>{
    if(event.code!=="Space")return;
    if(modal){close();return;}
    if(!point || performance.now()-point.time>350){point=null;return;}
    const img=document.createElement("img");
    img.src=point.src;point=null;
    modal=document.createElement("dialog");
    modal.className="hj-original-preview";
    modal.setAttribute("aria-label","预览原图，点击、空格或 Esc 返回");
    modal.onclick=close;modal.oncancel=close;
    modal.append(img);document.body.append(modal);modal.showModal();
  });
})();
