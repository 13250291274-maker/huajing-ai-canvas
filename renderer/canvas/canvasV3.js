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
  const thumbs=new Map(), queue=[];
  let decoding=0;
  function pump() {
    while(decoding<2 && queue.length) {
      const work=queue.shift();
      decoding++;
      work().finally(()=>{decoding--;pump();});
    }
  }
  function thumb(source) {
    if(thumbs.has(source))return thumbs.get(source);
    const promise=new Promise(resolve=>{
      queue.push(async()=>{
        let bitmap;
        try {
          if(!thumbs.has(source))return resolve(null);
          const file=await (await fetch(source)).blob();
          if(file.type==="image/gif")return resolve(null);
          bitmap=await createImageBitmap(file,{resizeWidth:512,resizeQuality:"medium"});
          if (bitmap.height>4096)return resolve(null);
          const surface=new OffscreenCanvas(bitmap.width,bitmap.height);
          surface.getContext("2d").drawImage(bitmap,0,0);
          const blob=await surface.convertToBlob({type:"image/webp",quality:0.88});
          resolve(thumbs.has(source) ? URL.createObjectURL(blob) : null);
        } catch {resolve(null);} finally {bitmap?.close();}
      });
    });
    thumbs.set(source,promise);
    pump();
    if(thumbs.size>96)discard(thumbs.keys().next().value);
    return promise;
  }
  function discard(url) {
    const preview=thumbs.get(url);
    if (!preview)return;
    thumbs.delete(url);
    preview.then(value=>{if(value) URL.revokeObjectURL(value);});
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

  const visible=new Set();
  function resize(img) {
    const url=img.getAttribute("src");
    if(!url?.startsWith("blob:"))return;
    const width=img.getBoundingClientRect().width*(window.devicePixelRatio || 1);
    if(width>512 || width===0 || (img.naturalWidth && img.naturalWidth<=640 && !img.srcset)){
      if(img.srcset)img.removeAttribute("srcset");
      return;
    }
    if(img.srcset || !img.complete || !img.naturalWidth || img.naturalHeight>img.naturalWidth*8) return;
    thumb(url).then(preview=>{
      if(preview && visible.has(img) && img.isConnected && img.getAttribute("src")===url &&
        img.getBoundingClientRect().width*(window.devicePixelRatio||1)<=512)img.srcset=preview+" 1x";
    });
  }
  let idle;
  function schedule() {
    clearTimeout(idle);
    idle=setTimeout(()=>visible.forEach(img=>{
      if(img.isConnected)resize(img);
      else visible.delete(img);
    }),160);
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
  window.addEventListener("pagehide",()=>{observer.disconnect();visible.clear();thumbs.forEach((_,url)=>discard(url));});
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
