// Shared by the desktop background and canvas. Only immutable asset versions are cached.
(() => {
  "use strict";
  const MiB = 1024 * 1024;
  const cache = new Map();
  let used = 0;
  const encode = bytes => {
    if (bytes.toBase64) return bytes.toBase64();
    let text = "";
    for (let i=0; i<bytes.length; i+=32768) text += String.fromCharCode(...bytes.subarray(i,i+32768));
    return btoa(text);
  };
  const decode = str => Uint8Array.fromBase64 ? Uint8Array.fromBase64(str) : Uint8Array.from(atob(str), c => c.charCodeAt(0));
  const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    n => n.toString(16).padStart(2, "0")).join("");
  const manual = message => Object.assign(new Error(message), { reason: "manual_action_required" });
  function slots(inputs, globals, prefs = {}) {
    const entries = globals ? globals.map((file,index) => ({file, id:"global-" + index, name:file.name || "全局图" + (index+1)}))
      : inputs.filter(x => ["file","image","result"].includes(x.node.kind)).map(x =>
        ({id:x.edgeId, assetId:x.node.assetId, name:x.node.kind === "file" ? x.node.title : x.label}));
    const order = new Map((Array.isArray(prefs.order) ? prefs.order : []).map((v,i)=>[v,i]));
    // Global references already have an explicit order, independent of the connected image list.
    if (!globals) entries.sort((a,b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
    return entries.map((item,i) => ({...item, index:i, role:String(prefs.roles?.[item.id] || "").slice(0,36)}));
  }
  let catalog;
  async function fingerprint(blob) {
    if(!blob?.size) throw manual("参考图为空，请重新选择");
    if(blob.type && typeof blob.slice==="function") {
      catalog ||= import("./workbench/domain/assetCatalog.mjs").catch(()=>null);
      const helper=await catalog;
      if(helper)return helper.readBlobFingerprint(blob,{digest:sha});
    }
    const bytes=new Uint8Array(await blob.arrayBuffer());
    return {bytes,sha256:await sha(bytes)};
  }
  function originalDimensions(bytes) {
    if(bytes.length<24)return "";
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if(view.getUint32(0)===0x89504e47 && view.getUint32(12)===0x49484452)
      return view.getUint32(16)+"×"+view.getUint32(20);
    if(view.getUint16(0)===0xffd8) {
      for(let i=2;i+9<bytes.length && bytes[i]===255;) {
        const marker=bytes[i+1],size=view.getUint16(i+2);
        if(marker===218 || size<2)break;
        if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker))
          return view.getUint16(i+7)+"×"+view.getUint16(i+5);
        i+=size+2;
      }
    }
    return "";
  }
  async function processBlob(blob, mode) {
    const {bytes,sha256:digest}=await fingerprint(blob);
    const key = digest + ":" + blob.type + ":" + mode;
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key); cache.set(key,hit);
      return hit;
    }
    let data = bytes, mimeType = blob.type || "image/png", dimensions = originalDimensions(bytes);
    const max = mode === "balanced" ? 2048 : mode === "draft" ? 1024 : 0;
    // Never flatten alpha or transcode animation. Failure leaves original bytes intact.
    if (max && /^(image\/jpeg|image\/png)$/.test(blob.type) && typeof createImageBitmap === "function") {
      let bmp;
      try {
        const animated = blob.type === "image/png" && new TextDecoder("latin1").decode(bytes.subarray(0,4096)).includes("acTL");
        if (!animated) {
          bmp = await createImageBitmap(blob,{imageOrientation:"from-image"});
          dimensions = bmp.width+"×"+bmp.height;
          const scale = max/Math.max(bmp.width,bmp.height);
          if (scale < 1) {
            const canvas = new OffscreenCanvas(Math.max(1,Math.round(bmp.width*scale)),Math.max(1,Math.round(bmp.height*scale)));
            const ctx=canvas.getContext("2d");
            ctx.imageSmoothingQuality="high";
            ctx.drawImage(bmp,0,0,canvas.width,canvas.height);
            const copy=await canvas.convertToBlob({type:blob.type,quality:mode==="draft" ? 0.84 : 0.94});
            if (copy.size && copy.size < bytes.length && copy.type === blob.type) {
              dimensions += " → "+canvas.width+"×"+canvas.height;
              data=new Uint8Array(await copy.arrayBuffer());
            }
          }
        }
      } catch {} finally { bmp?.close(); }
    }
    const result={ mimeType, base64:encode(data), originalHash:digest, sha256:data===bytes?digest:await sha(data),
      size:data.length, originalSize:bytes.length, dimensions };
    if (data.length<=12*MiB) {
      // Concurrent duplicate requests share a budget even when their reads race.
      if (cache.has(key)) return cache.get(key);
      cache.set(key,result); used+=data.length;
      while (used>32*MiB) {
        const oldest=cache.keys().next().value;
        used-=cache.get(oldest).size;
        cache.delete(oldest);
      }
    }
    return result;
  }
  async function prepare(entries, prefs, load, progress = ()=>{}, live = ()=>true) {
    const mode = ["balanced","draft"].includes(prefs?.mode) ? prefs.mode : "original";
    const output = new Array(entries.length);
    let next=0, done=0, total=0, stopped=false;
    const prepared=new Map();
    async function read(e,i) {
      const blob=e.file ? new Blob([decode(e.file.base64)],{type:e.file.mimeType || "image/png"}) : await load(e.assetId);
      if(!blob)throw manual("找不到第 "+(i+1)+" 张参考图");
      if(blob.size>128*MiB)throw manual("第 "+(i+1)+" 张参考图超出内存预算");
      return processBlob(blob,mode);
    }
    async function worker() {
      while (!stopped && next<entries.length) {
        const i=next++, e=entries[i];
        if (!live()) throw manual("已取消准备");
        // Same immutable asset selected twice shares one in-flight read, but keeps both ordered roles.
        const key=e.file || e.assetId;
        if(!prepared.has(key))prepared.set(key,read(e,i));
        const value=await prepared.get(key);
        total+=value.size;
        if (total>128*MiB) throw manual("本次附件超过 128 MiB 内存预算，请分组或选用均衡模式");
        const suffix=value.mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi,"") || "png";
        const stem=String(e.name || "ref").replace(/[\\/:*?"<>|]/g,"_").slice(0,96);
        const name=/\.[\w]{1,7}$/.test(stem) ? stem : stem+"."+suffix;
        output[i]={...value, name:entries.length>1?name.replace(/(\.\w+)$/, "-"+(i+1)+"$1"):name,
          slotId:e.id, role:e.role, index:i, ...(e.assetId?{assetId:e.assetId}:{})};
        if (live()) progress(++done,entries.length,output[i]);
      }
    }
    await Promise.all([worker(),worker()]).catch(e=>{stopped=true;throw e;});
    return output;
  }
  function snapshot(task, prompt, images, platform, mode) {
    return { prompt, platform, mode, ratio:task.aspectRatioEnabled ? task.aspectRatio : "auto",
      transparent:Boolean(task.transparentBackground), createdAt:Date.now(),
      slots:images.map((item,index)=>({index,slotId:item.slotId,assetId:item.assetId,mimeType:item.mimeType, role:item.role||"", originalHash:item.originalHash||"",
        sha256:item.sha256||"", size:item.size||0, originalSize:item.originalSize||0, dimensions:item.dimensions||""})) };
  }
  function checkPrompt(text, count, mode) {
    const problems=[];
    const refs=[...text.matchAll(/(?:图片?|参考图)\s*(\d{1,2})(?![\d:：比])/gu)];
    if (refs.some(m=>Number(m[1])>count)) problems.push("正文引用了未连接的图片编号");
    if (/纯白背景|白底图/.test(text) && /室内场景|透明背景/.test(text)) problems.push("背景要求可能冲突");
    if (mode==="image" && /只(?:要|输出|返回)文[字本]|不要(?:生图|生成图片)/.test(text)) problems.push("只要文字与生图模式冲突");
    if (/(\{\{[^{}\n]{1,40}\}\}|【(?:产品名|商品名|卖点|背景|品牌|主体)】)/u.test(text)) problems.push("可能仍有未填变量");
    const lines=text.split(/\n+/).map(s=>s.trim()).filter(Boolean);
    if (new Set(lines).size!==lines.length) problems.push("存在相同的段落");
    return problems;
  }
  function preflight(prompt,count,followUp=false) {
    if (/\{\{[^{}\r\n]{1,24}\}\}/.test(prompt))throw manual("请先填写双花括号中的模板变量");
    if (!followUp && [...prompt.matchAll(/(?:^|[^\w])(?:参考图|图|图片)\s*(\d{1,2})(?![\d:：比])/gu)]
        .some(m=>+m[1]<1 || +m[1]>count))throw manual("正文引用了不存在的图片编号，请检查图片设置");
  }
  globalThis.__hjMedia={prepare,processBlob,slots,sha,encode,decode,snapshot,checkPrompt,preflight,manual};
})();
