// A bounded local staging area. A preview never becomes a project node.
(() => {
  "use strict";
  const TTL = 24*3600000;
  const budget=256*1024*1024;
  const media=globalThis.__hjMedia;
  const scopeKey=m=>JSON.stringify([m.projectId,m.taskId,m.runId,m.deliveryId]);
  const fileKey=m=>JSON.stringify([scopeKey(m),m.index]);
  const validHash=s=>typeof s==="string" && /^[a-f0-9]{64}$/.test(s);
  let opening;
  // File bytes never enter the canvas IPC acknowledgement. Only local, verified receipts resolve here.
  const verified=new WeakMap();
  const blobFor=image=>verified.get(image);
  function database() {
    if (!opening) opening=new Promise((resolve,reject)=>{
      const r=indexedDB.open("huajing-result-spool",1);
      r.onupgradeneeded=()=>r.result.createObjectStore("parts",{keyPath:"key"});
      r.onsuccess=()=>{r.result.onversionchange=()=>{r.result.close();opening=null;};resolve(r.result);};
      r.onerror=()=>reject(r.error);
    }).catch(error=>{opening=null;throw error;});
    return opening;
  }
  async function transaction(mode,fn) {
    const db=await database();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction("parts",mode);
      let result;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error||Error("暂存未完成"));
      fn(tx.objectStore("parts"),value=>{result=value;},err=>{tx.abort();reject(err);});
    });
  }
  function cleanup(filter=()=>false){
    return transaction("readwrite",store=>{
      const req=store.openCursor();
      req.onsuccess=()=>{
        const cur=req.result;
        if(!cur)return;
        if(cur.value.until<=Date.now() || filter(cur.value))cur.delete();
        cur.continue();
      };
    });
  }
  function validate(m){
    if (![m.projectId,m.taskId,m.runId,m.deliveryId].every(v=>typeof v==="string" && v && v.length<256) ||
      !Number.isInteger(m.index)||!Number.isInteger(m.total)||m.index<0||m.index>=m.total||m.total>32||!validHash(m.source))
      throw Error("回传位置不匹配");
  }
  async function find(m){
    validate(m);
    const row=await transaction("readonly",(store,set)=>{
      const r=store.get(fileKey(m));r.onsuccess=()=>set(r.result);
    });
    return row && row.until>Date.now() && row.source===m.source && row.total===m.total ? row : null;
  }
  const receipt=row=>row?{staged:true,index:row.index,source:row.source,sha256:row.sha256,mimeType:row.blob.type,sourceKind:row.kind}:null;
  async function verify(blob) {
    if (!blob.size||blob.size>48*1024*1024) throw Error("图片字节数异常");
    const bytes=new Uint8Array(await blob.slice(0,40).arrayBuffer());
    const type=globalThis.__jsbResultDeliveryPolicy.imageMime(bytes);
    if (!type || blob.type!==type) throw Error("图片格式不符");
    const image=await createImageBitmap(blob);
    try {
      if(!image.width || !image.height || image.width*image.height>100000000) throw Error("图片分辨率异常");
      const ratio=Math.min(1,280/Math.max(image.width,image.height));
      const c=new OffscreenCanvas(Math.max(1,Math.round(image.width*ratio)),Math.max(1,Math.round(image.height*ratio)));
      c.getContext("2d").drawImage(image,0,0,c.width,c.height);
      return "data:image/webp;base64,"+media.encode(new Uint8Array(await (await c.convertToBlob({type:"image/webp",quality:.76})).arrayBuffer()));
    } finally { image.close(); }
  }
  async function put(m,live) {
    validate(m);
    if(typeof m.image?.base64!=="string"||m.image.base64.length>64*1024*1024)throw Error("图片超限");
    const bytes=media.decode(m.image.base64);
    const blob=new Blob([bytes],{type:m.image.mimeType});
    const preview=await verify(blob);
    const sha256=await media.sha(bytes);
    const {projectId,taskId,runId,deliveryId,index,total,source}=m;
    const row={key:fileKey(m),scope:scopeKey(m),projectId,taskId,runId,deliveryId,index,total,source,
      kind:m.image.sourceKind==="pixels"?"pixels":"website",blob,sha256,until:Date.now()+TTL};
    return transaction("readwrite",(store,set,fail)=>{
      let used=0,count=1;
      const req=store.openCursor();
      req.onsuccess=()=>{
        const cur=req.result;
        if(cur) {
          const old=cur.value;
          if(old.until<=Date.now())cur.delete();
          else if(old.key===row.key){
            if(old.sha256!==row.sha256 || old.source!==row.source || old.total!==total)return fail(Error("同一回传位置的内容变化，请核对原会话"));
          } else {
            used+=old.blob.size;
            if (old.scope===row.scope) {
              if(old.total!==total)return fail(Error("结果张数已变化"));
              count++;
            }
          }
          cur.continue();return;
        }
        if(!live() || used+blob.size>budget)return fail(Error("暂存空间不足或任务已取消"));
        store.put(row);set({part:receipt(row),count,preview});
      };
    });
  }
  async function hydrate(m) {
    const images=[];
    for (const [index,part] of m.images.entries()) {
      if(part.index!==index || !part.staged)throw Error("图片顺序不正确");
      const row=await find({...m,index,source:part.source,total:m.images.length});
      if(!row || row.sha256!==part.sha256)throw Error("暂存图片不完整");
      const data=new Uint8Array(await row.blob.arrayBuffer());
      if(await media.sha(data)!==row.sha256)throw Error("图片摘要不匹配");
      const image={mimeType:row.blob.type,sourceKind:row.kind,sha256:row.sha256};
      verified.set(image,row.blob);
      images.push(image);
    }
    return {...m,images};
  }
  const list=(projectId,taskId)=>transaction("readonly",(store,set)=>{
    const rows=[],r=store.openCursor();
    r.onsuccess=()=>{
      const cur=r.result;
      if(!cur){set(rows.sort((a,b)=>a.index-b.index));return;}
      const v=cur.value;
      if(v.until>Date.now()&&v.projectId===projectId&&v.taskId===taskId)rows.push(v);
      cur.continue();
    };
  });
  globalThis.__hjSpool={put,hydrate,blobFor,cleanup,scopeKey,list,verify,lookup:async m=>receipt(await find(m))};
})();
