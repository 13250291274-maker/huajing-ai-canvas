// Opt-in sample images are small local thumbnails. Never serialize project asset references into a recipe.
(() => {
  "use strict";
  const {button,node,modal}=globalThis.__hjTransferUI;
  const cut=(s,n=160)=>typeof s==="string"?s.slice(0,n):"";
  const image=(src,alt)=>{
    const img=node("img","","hj-sample"); img.alt=alt;img.src=src;img.title=alt;return img;
  };
  function clean(data) {
    if (!data || typeof data!=="object" || Array.isArray(data)) throw Error("配方元数据无效");
    if (!Array.isArray(data.roles) || data.roles.length>128 || data.roles.some(r=>typeof r!=="string"))throw Error("配方图号无效");
    const copy={roles:data.roles.map(r=>cut(r,36)),mode:cut(data.mode,16),platform:cut(data.platform),
      ratio:cut(data.ratio,32),transparent:Boolean(data.transparent),manual:Boolean(data.manual),
      revision:Number.isSafeInteger(data.revision) && data.revision>0 ? data.revision:1,
      family:cut(data.family,200),createdAt:Number(data.createdAt)||0};
    for(const field of ["sample","reference"]) {
      if (!data[field])continue;
      const v=data[field];
      if(typeof v!=="string" || v.length>96000 || !/^data:image\/webp;base64,[a-zA-Z0-9+/]+=*$/.test(v))throw Error("配方缩略图格式或大小无效");
      const start=atob(v.slice(v.indexOf(",")+1));
      if(!start.startsWith("RIFF") || start.slice(8,12)!=="WEBP")throw Error("缩略图校验失败");
      copy[field]=v;
    }
    return copy;
  }
  async function thumb(id,api,hash){
    if (!id) return "";
    const blob=await api.asset(id);
    if (!blob || (hash && await globalThis.__hjMedia.sha(await blob.arrayBuffer())!==hash))return "";
    const bmp=await createImageBitmap(blob);
    try {
      const scale=Math.min(240/Math.max(bmp.width,bmp.height),1);
      const c=node("canvas"); c.width=Math.max(1,Math.round(bmp.width*scale));c.height=Math.max(1,Math.round(bmp.height*scale));
      c.getContext("2d").drawImage(bmp,0,0,c.width,c.height);
      return c.toDataURL("image/webp",.74);
    } finally {bmp.close();}
  }
  function summary(h) {
    return ["版本 "+h.revision,h.platform,{text:"对话",image:"生图",auto:"自动"}[h.mode],h.ratio,
      h.transparent?"透明背景":"",h.manual?"正文需人工核对":"",...h.roles.map((r,i)=>"图"+(i+1)+" "+(r||"未标用途"))].filter(Boolean).join(" · ");
  }
  async function capture(id,api,save) {
    const {record}=await api.record(id);
    if(!["text_result","result"].includes(record.kind))throw Error("请选择结果节点");
    const data=record.generationSnapshot||{}, slots=data.slots||[];
    const manual=!data.prompt || data.manualWebsite;
    const h={roles:slots.map(x=>x.role||""),mode:data.mode,platform:data.platform,ratio:data.ratio,
      transparent:data.transparent,manual,revision:1,createdAt:data.createdAt};
    const d=modal("存为成功配方"),name=node("input"),prompt=node("textarea");
    name.placeholder="配方名称";name.maxLength=80;prompt.rows=7;prompt.maxLength=100000;
    prompt.value=manual?"":data.prompt;
    name.value=(prompt.value||record.title||"").slice(0,28);
    d.append(node("p",summary(h)),name,node("p",manual?"无法确认本轮实际正文，请按原对话补录。":"来自本轮提交记录。可改成模板，必填用 {{商品名}}，可选用 【背景?】。"),prompt);
    if (manual && data.prompt) d.append(node("small","原草稿仅供参考 · "+data.prompt));
    const opt=node("input");opt.type="checkbox";const label=node("label");
    label.append(opt,document.createTextNode(" 同时保存下方缩略图，导出备份会包含样图"));
    const previews=node("div","","hj-row");
    if (record.kind==="result") {
      d.append(node("p",({pixels:"网页像素副本",website:"网页可读文件，原图待核实",selected:"手选文件"})[record.sourceKind]||"来源未确认"));
      const first=slots[0];
      const [before,after]=await Promise.all([thumb(first?.assetId,api,first?.originalHash).catch(()=>""),thumb(record.assetId,api,record.resultHash).catch(()=>"")]);
      if(!d.open)return;
      if(after) {
        if(before)previews.append(image(before,"图1 · 参考图"));
        previews.append(image(after,"结果样图"));d.append(previews,label);
        opt.onchange=()=>{h.sample=opt.checked?after:"";h.reference=opt.checked?before:"";};
      }
    }
    d.append(node("p","仅复用文字和用途。再次使用时请连接新图片，并核对图号、平台与参数。"),
      button("保存配方",async b=>{
        if (!name.value.trim() || !prompt.value.trim())throw Error("请补全名称和正文");
        b.disabled=true;
        try {
          const id="recipe."+crypto.randomUUID();
          await save({id,group:"recipe",categoryId:"recipe",category:"成功配方",title:name.value.trim(),content:prompt.value.trim(),
            tags:["成功配方",h.mode==="image"?"图片":h.mode==="text"?"文字":"作品"],strength:"core",polarity:"positive",desc:summary(h),
            updatedAt:Date.now(),history:clean({...h,family:id})});
          d.close();api.toast("已保存到提示词库 · 我的");
        } finally {b.disabled=false;}
      }));
  }
  function attach(card,id,api,save) {
    const label=card.querySelector(".media-node__label,.text-result-node__label")||card;
    if(!id||card.querySelector(".hj-recipe"))return;
    const b=button("存为配方",()=>capture(id,api,save)); b.classList.add("hj-recipe");
    b.title="存为成功配方"; b.onpointerdown=e=>e.stopPropagation();label.append(b);
  }
  async function version(item,items,save,base=item) {
    const d=modal("复制为新版 · 保留所有历史版本");
    const title=node("input"),content=node("textarea"); title.value=base.title;content.rows=8;content.value=base.content;
    title.maxLength=80; content.maxLength=100000;
    d.append(title,content,node("small","旧版本保持不变，可在版本对比中恢复。"));
    d.append(button("保存新版",async b=>{
      if(!title.value.trim()||!content.value.trim())throw Error("请填写名称与正文");
      b.disabled=true;
      try {
        const h=clean(base.history||{roles:[],manual:true}),family=item.history?.family||item.id;
        h.family=family;
        h.revision=1+Math.max(1,...items.filter(x=>x.history?.family===family).map(x=>x.history.revision));
        const edited=content.value.trim()!==base.content;
        if(edited){delete h.sample;delete h.reference;h.manual=true;}
        await save({...base,id:"recipe."+crypto.randomUUID(),group:"recipe",category:"成功配方",categoryId:"recipe",history:h,
          title:title.value.trim(),content:content.value.trim(),desc:summary(h),updatedAt:Date.now()});
        d.close();
      }finally{b.disabled=false;}
    }));
  }
  async function exportRecipe(it){
    const {validateCreationRecipe,exportCreationRecipeJson}=await import("./workbench/domain/creationRecipe.mjs");
    const h=it.history||{};
    const recipe=validateCreationRecipe({recipeId:it.id,name:it.title,category:"通用",revision:h.revision||1,
      generation:{promptTemplate:it.content.replace(/【([^【】\n]{1,24})】/g,"{{$1}}")}});
    const data=exportCreationRecipeJson(recipe);
    const href=URL.createObjectURL(new Blob([data],{type:"application/json"}));
    const a=node("a");a.href=href;a.download="Huajing-Creation-Recipe.json";a.click();
    setTimeout(()=>URL.revokeObjectURL(href),30000);
  }
  function detail(body,it,items,save){
    const h=it.history;
    if(h?.reference)body.append(image(h.reference,"图1 · 参考图"));
    if(h?.sample)body.append(image(h.sample,"结果样图"));
    if(h)body.append(node("p",summary(h)));
    const controls=node("div","","hj-row");
    controls.append(button(h?"复制为新版":"另存为配方",()=>version(it,items,save)),button("导出工作台配方",()=>exportRecipe(it)));
    const family=h?.family||it.id;
    const variants=items.filter(x=>x.id===family || x.history?.family===family);
    if(variants.length>1)controls.append(button("对比与恢复",()=>{
      const d=modal("比较版本 · 恢复会创建新版本"),compare=node("div","","hj-compare");
      for(const v of variants) {
        const col=node("div","","hj-card");
        col.append(node("b","v"+(v.history?.revision||1)+" · "+v.title));
        if(v.history?.sample)col.append(image(v.history.sample,v.title));
        col.append(node("p",v.content),button("恢复此版",()=>version(it,items,save,v)));compare.append(col);
      }
      d.append(compare);
    }));
    body.append(controls);
  }
  globalThis.__hjRecipes={attach,clean,detail,image,summary};
})();
