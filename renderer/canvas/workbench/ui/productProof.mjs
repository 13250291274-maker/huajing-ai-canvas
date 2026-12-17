import {TEXT_COMPOSITE_ORIGIN_TAG} from "../domain/textLayer.mjs";

export async function openProof({doc,root,action,assetId,run,brand,name}) {
  const result=await createImageBitmap(await action("blob",{assetId}));
  const bitmaps=[result];
  const dialog=doc.createElement("dialog");
  dialog.className="ha-dialog ha-proof";
  root.append(dialog);
  const make=(tag,text="",cls="")=>{
    const n=doc.createElement(tag);n.textContent=text;n.className=cls;return n;
  };
  const range=(min,max,value)=>{
    const slider=make("input");
    Object.assign(slider,{type:"range",min,max,value});return slider;
  };
  const group=(...nodes)=>{const r=make("div","","ha-row");r.append(...nodes);return r;};
  const button=(label,fn)=>{
    const b=make("button",label,"ha-btn");b.type="button";
    b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){info.textContent=e.message;}finally{b.disabled=false;}};
    return b;
  };
  const info=make("p","","ha-note");info.role="status";
  const release=()=>{for(const b of bitmaps)b.close();dialog.remove();};
  try {
    const {width:w,height:h}=result;
    if(w*h>48000000)throw Error("超过 4800 万像素，请使用工作台分片精修。");
    let original=null,logo=null;
    if(run.reference) {
      try {original=await createImageBitmap(await action("blob",run.reference));bitmaps.push(original);}
      catch {info.textContent="原图不可用，当前仅可排版。";}
    }
    if(brand?.logo) {
      try {logo=await createImageBitmap(await action("blob",brand.logo));bitmaps.push(logo);}
      catch {info.textContent="未找到品牌 Logo。";}
    }
    const surface=make("canvas");surface.width=w;surface.height=h;
    const ctx=surface.getContext("2d");
    const strokes=[];
    const brush=range(1,25,6), scale=range(20,200,100), x=range(-100,100,0), y=range(-100,100,0);
    const caption=make("input");caption.type="text";caption.placeholder="可选标题（仅用于本地合成）";caption.maxLength=80;
    const color=make("input");color.type="color";color.value=brand?.palette?.match(/#[a-f0-9]{6}/i)?.[0] || "#ffffff";
    const addLogo=make("input");addLogo.type="checkbox";
    const opacity=range(0,100,0);
    const size=range(2,14,6);
    let dragging=null;
    const drawSource=()=>{
      const k=Math.min(w/original.width,h/original.height)*Number(scale.value)/100;
      const sw=Math.round(original.width*k),sh=Math.round(original.height*k);
      ctx.drawImage(original,Math.round((w-sw)/2+w*Number(x.value)/100),Math.round((h-sh)/2+h*Number(y.value)/100),sw,sh);
    };
    function draw(preview=true) {
      ctx.clearRect(0,0,w,h);
      ctx.drawImage(result,0,0);
      if(original) {
        ctx.save();ctx.globalAlpha=preview?Number(opacity.value)/100:0;
        if(ctx.globalAlpha>0)drawSource();
        ctx.restore();
        if (strokes.length) {
          ctx.save();ctx.beginPath();
          for (const pt of strokes) {
            ctx.moveTo(pt.x+pt.r,pt.y);
            ctx.arc(pt.x,pt.y,pt.r,0,2*Math.PI);
          }
          ctx.clip();drawSource();ctx.restore();
        }
      }
      if(logo && addLogo.checked) {
        const k=Math.min(w*.18/logo.width,h*.12/logo.height);
        ctx.drawImage(logo,Math.round(w*.05),Math.round(h*.05),logo.width*k,logo.height*k);
      }
      if(caption.value) {
        ctx.fillStyle=color.value;
        ctx.font=`bold ${Math.round(Math.min(w,h)*Number(size.value)/100)}px "${(brand?.font || "Microsoft YaHei").replace(/["\\]/g,"")}", sans-serif`;
        ctx.fillText(caption.value,w*.05,h*.9,w*.9);
      }
    }
    const dot=e=>{
      const box=surface.getBoundingClientRect();
      const pt={x:(e.clientX-box.left)*w/box.width,y:(e.clientY-box.top)*h/box.height,r:Math.min(w,h)*Number(brush.value)/200};
      const n=dragging?Math.ceil(Math.hypot(pt.x-dragging.x,pt.y-dragging.y)/Math.max(1,pt.r/2)):1;
      for(let i=1;i<n;i++)strokes.push({...pt,x:dragging.x+(pt.x-dragging.x)*i/n,y:dragging.y+(pt.y-dragging.y)*i/n});
      strokes.push(pt);dragging=pt;draw();
    };
    if(original) {
      surface.onpointerdown=e=>{surface.setPointerCapture(e.pointerId);dot(e);};
      surface.onpointermove=e=>{if(dragging)dot(e);};
      surface.onlostpointercapture=()=>{dragging=null;};
    }
    dialog.append(group(make("h3",`商品保护与排版 · ${w} × ${h}`),button("关闭",()=>dialog.close())),surface);
    if(original)dialog.append(make("p","拖动叠图滑块核对位置，调整缩放与偏移。用画笔涂过商标、包装或商品，恢复对应的原图区域。导出不包含叠图预览。","ha-note"),
      group("叠图",opacity,"缩放",scale,"水平",x,"垂直",y),group("笔刷",brush,button("清除保护区",()=>{strokes.length=0;draw();})));
    dialog.append(group(caption,color,"字号",size));
    if(logo)dialog.append(group(addLogo,"叠加品牌 Logo"));
    const sizes=[["原尺寸",w,h],["1:1",1080,1080],["3:4",1080,1440],["16:9",1920,1080]];
    const line=group("白底适配");
    const choices=sizes.map(([label],i)=>{
      const c=make("input");c.type="checkbox";c.checked=i===0;const l=make("label");l.append(c,label);line.append(l);return c;
    });
    const save=button("合成并导出",async()=>{
      if(!choices.some(c=>c.checked))throw Error("请至少选择一个尺寸。");
      info.textContent="正在生成本地 PNG…";draw(false);
      try {
        const items=[];
        for(const [i,[label,tw,th]] of sizes.entries()) {
          if(!choices[i].checked)continue;
          const target=new OffscreenCanvas(tw,th),p=target.getContext("2d");
          if(i>0){p.fillStyle="#ffffff";p.fillRect(0,0,tw,th);}
          const k=Math.min(tw/w,th/h),dw=Math.round(k*w),dh=Math.round(k*h);
          p.drawImage(surface,Math.floor((tw-dw)/2),Math.floor((th-dh)/2),dw,dh);
          const title=name+"-"+label.replace(":","x");
          const fav=await action("favorite",{file:await target.convertToBlob({type:"image/png"}),name:title,
            tags:caption.value || addLogo.checked ? [TEXT_COMPOSITE_ORIGIN_TAG,"本地排版"]:["商品保护"]});
          items.push({order:i+1,productDir:title,outputAssetIds:[fav.favoriteId],localFavorite:true});
        }
        const result=await action("deliver",{items,name:name+"-交付"});
        info.textContent=result.status==="cancelled"?"已取消导出，成品保存在本地收藏。":`已导出 ${items.length} 张 PNG，成品保存在本地收藏。`;
      } finally {draw();}
    });
    save.classList.add("ha-main");
    line.append(save);dialog.append(line,info);
    for(const control of [x,y,scale,opacity,caption,color,addLogo,size])control.oninput=()=>draw();
    draw();dialog.onclose=release;dialog.showModal();
  } catch(e) {release();throw e;}
}
