(() => {
  "use strict";
  const media = globalThis.__hjMedia;
  const events = new Map();
  const labels = {prepare:"已准备",ready:"准备完成",upload:"网页已接收",sent:"提问已确认",download:"已暂存",preview:"预览 · 正在取图",saved:"已保存",waiting:"等待恢复"};
  function node(tag,text,cls) {
    const el=document.createElement(tag);
    if (text) el.textContent=text;
    if (cls) el.className=cls;
    return el;
  }
  function button(text,fn) {
    const el=node("button",text,"hj-btn nodrag nowheel");
    el.type="button";
    el.onclick=e=>{e.stopPropagation();Promise.resolve().then(()=>fn(el)).catch(err=>alert(err.message));};
    return el;
  }
  function modal(title) {
    const dialog=node("dialog","","hj-modal");
    const head=node("div","","hj-row");
    head.append(node("strong",title),button("关闭",()=>dialog.close()));
    dialog.append(head);document.body.append(dialog);
    dialog.onclose=()=>dialog.remove();dialog.showModal();
    return dialog;
  }
  const format=n=>n<1024*1024 ? Math.ceil(n/1024)+" KB" : (n/1048576).toFixed(1)+" MB";
  function inputList(graph,task) {
    return task.inputEdgeOrder.map(id=>{
      const edge=graph.edges.find(x=>x.id===id && x.target===task.id);
      return {edgeId:id,node:graph.nodes.find(n=>n.id===edge?.source)};
    }).filter(x=>x.node);
  }
  async function preview(id,api,prompt,history,apply) {
    const {project,record}=await api.record(id);
    const key="transferPrefs:"+id, refKey="taskRefMode:"+id, modeKey="taskGeminiOutput:"+id;
    const store=chrome.storage.local, prefs=await store.get([key,refKey,modeKey]);
    const global=prefs[refKey]==="global";
    const refs=global?(await store.get("globalRefImages")).globalRefImages||[]:null;
    const slots=media.slots(inputList(project.graph,record),refs,prefs[key]||{});
    const d=modal("应用预览 · "+slots.length+" 张参考图");
    const body=node("textarea");body.rows=7;body.readOnly=true;body.value=prompt;d.append(body);
    if(history)d.append(node("p","历史设置 · "+globalThis.__hjRecipes.summary(history)));
    for(const [i,e] of slots.entries()) d.append(node("div","图 "+(i+1)+" · "+(e.name||"当前输入")+" · "+(history?.roles[i]||e.role||"未标用途")));
    const problems=media.checkPrompt(prompt,slots.length,prefs[modeKey]);
    if(history?.roles.length && history.roles.length!==slots.length)problems.push("历史配方包含 "+history.roles.length+" 个位置。请补齐图片或调整图号。");
    for(const p of problems)d.append(node("p","请核对 · "+p));
    d.append(node("small","仅写入当前任务，不自动更改模型、模式和平台。"));
    d.append(button("仅写正文",()=>{apply();d.close();}));
    if(history?.roles.some(Boolean) && slots.length===history.roles.length) d.append(button("写入正文与图号用途",async()=>{
      const roles=Object.fromEntries(slots.map((e,i)=>[e.id,history.roles[i]]));
      const prev=(await store.get(key))[key]||{};
      if(JSON.stringify(prev)!==JSON.stringify(prefs[key]||{}))throw Error("图片设置已变化，请重新应用");
      apply();
      await store.set({[key]:{...prev,roles:{...prev.roles,...roles}}});d.close();
    }));
  }
  async function preferences(id,api) {
    const prefsKey="transferPrefs:"+id, refKey="taskRefMode:"+id;
    const store=chrome.storage.local;
    const prefs=await store.get([prefsKey,refKey]);
    const global=prefs[refKey]==="global";
    const refs=global?(await store.get("globalRefImages")).globalRefImages || []:null;
    const options=prefs[prefsKey]||{};
    const {project,record}=await api.record(id);
    const entries=media.slots(inputList(project.graph,record),refs,options);
    const dialog=modal("参考图与发送设置 · "+entries.length+" 张");
    const urls=[];
    dialog.addEventListener("close",()=>urls.forEach(url=>URL.revokeObjectURL(url)));
    const select=node("select");
    for(const [k,label] of [["original","原图 · 保留字节"],["balanced","均衡 · 最长边 2048"],["draft","快速草稿 · 最长边 1024"]]) select.append(new Option(label,k));
    select.value=options.mode||"original";
    dialog.append(select,node("p",global?"使用全局参考图，顺序请在全局设置中修改。":"拖动缩略图或使用箭头调整发送顺序。保存后请核对正文里的图号，原始连线和素材保持不变。"),
      node("small","仅为较大的 JPEG、PNG 制作发送副本。透明素材、文字和精修建议保留原图。"));
    const previews=node("label"),toggle=node("input");
    toggle.type="checkbox";toggle.checked=localStorage.getItem("hjShowPreviews")!=="off";
    toggle.onchange=()=>{localStorage.setItem("hjShowPreviews",toggle.checked?"on":"off");if(!toggle.checked)events.forEach(e=>e.previews.clear());};
    previews.append(toggle,document.createTextNode(" 显示传输预览（全部任务）"));dialog.append(previews);
    const check=node("div","","hj-card");
    const modeKey="taskGeminiOutput:"+id,mode=(await store.get(modeKey))[modeKey];
    const warnings=media.checkPrompt(record.prompt||"",entries.length,mode);
    check.append(node("b","正文检查 · "+(warnings.length?warnings.join(" / "):"未发现常见冲突")));
    const text=node("textarea");text.rows=3;text.readOnly=true;text.value=record.prompt||"";check.append(text);
    dialog.append(check);
    const list=node("div");dialog.append(list);
    let moving,version=0;
    const roles=new Map(entries.map(e=>[e.id,e.role]));
    const draw=async()=>{
      const request=++version;
      list.replaceChildren();
      for(const [i,e] of entries.entries()) {
        if (!dialog.open || request!==version) return;
        const row=node("div","","hj-row hj-card");
        const name=node("span","图 "+(i+1)), img=node("img"), role=node("input"), info=node("small","读取中…");
        role.value=roles.get(e.id)||""; role.placeholder="用途，如商品、背景";role.maxLength=36;
        role.oninput=()=>roles.set(e.id,role.value);
        img.alt=e.name||"图片";img.draggable=!global;
        const move=(from,to)=>{
          if(global || !Number.isInteger(from) || to<0 || to>=entries.length || from===to) return;
          entries.splice(to,0,entries.splice(from,1)[0]);void draw();
        };
        img.ondragstart=ev=>{moving=i; ev.dataTransfer.setData("text/plain",String(i));};
        img.ondragend=()=>{moving=undefined;};
        row.ondragover=ev=>ev.preventDefault();
        row.ondrop=ev=>{ev.preventDefault();move(moving,i);moving=undefined;};
        row.append(name,img,role);
        if (!global) row.append(button("↑",()=>move(i,i-1)),button("↓",()=>move(i,i+1)));
        row.append(info);list.append(row);
        try {
          const blob=e.file?new Blob([media.decode(e.file.base64)],{type:e.file.mimeType}):await api.asset(e.assetId);
          if(!dialog.open || request!==version) return;
          if (!blob) throw Error("找不到原图");
          const url=URL.createObjectURL(blob);urls.push(url);img.src=url;
          const file=await media.processBlob(blob,select.value);
          info.textContent=[file.dimensions,format(file.originalSize)+(file.originalSize===file.size?"":" → "+format(file.size))].filter(Boolean).join(" · ");
        } catch(err){info.textContent=err.message;}
      }
    };
    select.onchange=()=>void draw();
    dialog.append(button("保存本任务设置",async()=>{
      const value={...options, mode:select.value, roles:{...options.roles,...Object.fromEntries(roles)}};
      if(!global) value.order=entries.map(e=>e.id);
      await store.set({[prefsKey]:value});dialog.close();api.toast("已保存，下次运行生效");
    }));
    const parts=await globalThis.__hjSpool.list(project.id,id).catch(()=>[]);
    if (parts.length && dialog.open) {
      dialog.append(node("h4","未完成回传 · 暂存 24 小时"),node("small","可单独另存已校验文件。补回缺图请在原网页点「重试图片回传」，不要重复运行。"));
      for(const part of parts) dialog.append(button("另存第 "+(part.index+1)+"/"+part.total+" 张 · "+part.runId.slice(-6)+(part.kind==="pixels"?" · 像素副本":" · 网页文件"),async()=>{
        if (part.until<=Date.now() || await media.sha(await part.blob.arrayBuffer())!==part.sha256)throw Error("文件过期或校验失败");
        const a=node("a");a.download="huajing-"+part.sha256.slice(0,8)+"-"+(part.index+1)+"."+part.blob.type.split("/")[1];
        a.href=URL.createObjectURL(part.blob);urls.push(a.href);a.click();
      }));
    }
    await draw();
  }
  function attach(card,id,api) {
    const meta=card.querySelector(".task-card__meta");
    const btn=button("图片设置",()=>preferences(id,api));
    const live=button("",()=>show(id));live.classList.add("hj-progress");live.hidden=true;
    meta.append(btn,live);live.dataset.hjTask=id;
    if(events.has(id)) update(live,events.get(id));
  }
  function update(el,ev){
    el.hidden=false;
    el.textContent=labels[ev.phase]+(ev.total?" "+ev.count+"/"+ev.total:"");
    el.title="点击查看本轮传输详情";
  }
  function show(id){
    const d=modal("图片收发 · 本轮记录");d.dataset.transferTask=id;d.append(node("div","","hj-log"));paint(d,events.get(id));
  }
  function paint(dialog,state){
    if(!state) return;
    const log=dialog.querySelector(".hj-log");log.replaceChildren(node("p",state.platform));
    for(const line of state.lines) log.append(node("div",line));
    for(const [i,src] of state.previews){
      const img=node("img");img.src=src;img.alt="结果预览 "+(i+1);img.title="仅预览，请以最终保存的文件为准";log.append(img);
    }
  }
  function receive(m) {
    if(!labels[m.phase])return;
    let state=events.get(m.taskId);
    if(state && state.runId!==m.runId && !["prepare","ready"].includes(m.phase)) return;
    if(!state || state.runId!==m.runId) {
      events.delete(m.taskId);
      state={lines:[],previews:new Map(),runId:m.runId};
      events.set(m.taskId,state);
      if(events.size>40)events.delete(events.keys().next().value);
    }
    Object.assign(state,{phase:m.phase,count:m.count,total:m.total,platform:m.platform||state.platform});
    if (m.preview && localStorage.getItem("hjShowPreviews")!=="off" && (state.previews.size<10 || state.previews.has(m.index)))state.previews.set(m.index,m.preview);
    state.lines.push(labels[m.phase]+(m.total?" "+m.count+"/"+m.total:"")+(m.size?" · 图 "+(m.index+1)+" "+format(m.size):"")+
      (m.ms!=null?" · "+Math.round(m.ms)+" ms":""));
    if(state.lines.length>40)state.lines.shift();
    for (const el of document.querySelectorAll("[data-hj-task]")) if(el.dataset.hjTask===m.taskId)update(el,state);
    for (const el of document.querySelectorAll("[data-transfer-task]")) if(el.dataset.transferTask===m.taskId)paint(el,state);
  }
  globalThis.__hjTransferUI={attach,receive,modal,node,button,preview};
})();
