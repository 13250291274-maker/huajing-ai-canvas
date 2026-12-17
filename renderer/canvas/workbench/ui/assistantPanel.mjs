import { PROVIDERS, RATIOS, localPlan, validateShots, planningPrompt, REVIEW_PROMPT } from "../domain/assistantPlan.mjs";
import { openProof } from "./productProof.mjs";
import { isTextCompositeItem } from "../domain/textLayer.mjs";

const EXAMPLE="蓝牙耳机，黑金风格，保留产品结构和 Logo，生成五张不同场景的图片，再制作三张竖版宣传图";
const STAGES={pending:"待提交",submitting:"正在提交",queued:"已排队",running:"生成中",completed:"已保存",paused:"已暂停",failed:"失败","submission-unknown":"待核对"};
const BRAND_KEY="huajing.assistant.brands.v1";
const DRAFT_KEY="huajing.assistant.draft.v1";
const listSize=20;
export function createAssistantPanel({document:doc,onAction}) {
  let root, project, timer, ref=null, selected=new Set(), busy=false, active=null, runs=[], previewUrl, selectionVersion=0;
  let needsReference=false;
  let editor, board, detail, feedback, recent, referenceBox, referenceList, brief, provider, brand, brandList, advanced;
  let shots=[],brands=[],applied="",theme="", currentId="",lastRender="";
  const urls=new Set();
  const action=(name,data={})=>onAction("assistant:"+name,data);
  const el=(tag,cls="",text="")=>{const n=doc.createElement(tag);n.className=cls;n.textContent=text;return n;};
  const row=(...children)=>{const r=el("div","ha-row");r.append(...children);return r;};
  function status(msg="",error=false){feedback.textContent=msg;feedback.dataset.warn=String(error);}
  function button(label,fn,primary=false) {
    const b=el("button",primary?"ha-btn ha-main":"ha-btn",label);
    b.type="button";
    b.addEventListener("click",async()=>{
      if(b.disabled)return;
      b.disabled=true;
      try {await fn();} catch(e){status(e.message,true);}
      finally {b.disabled=false;}
    });
    return b;
  }
  function field(label,control) {
    const f=el("label","ha-field");
    control.setAttribute("aria-label",label);
    f.append(el("span","ha-label",label),control);
    return f;
  }
  function input(value="",type="text") {
    const box=el("input");box.type=type;box.value=value;return box;
  }
  function select(values,selected) {
    const s=el("select");
    for(const [id,label] of values){const op=el("option","",label);op.value=id; s.append(op);}
    if (selected!==undefined) s.value=selected;
    return s;
  }
  function save() {
    try {localStorage.setItem(DRAFT_KEY,JSON.stringify({hadReference:needsReference,brief:brief.value,provider:provider.value,shots,applied,theme,advanced:advanced.checked}));}
    catch {status("本机空间不足，草稿未保存。",true);}
  }
  function releaseImages(){for(const url of urls) URL.revokeObjectURL(url);urls.clear();}
  function showImage(element,blob) {
    if (!element.isConnected) return;
    const url=URL.createObjectURL(blob);urls.add(url);element.src=url;
  }
  function confirm(title,copy,label) {
    return new Promise(resolve=>{
      const modal=el("dialog","ha-dialog");
      const cancel=button("返回修改",()=>modal.close("cancel"));
      const ok=button(label,()=>modal.close("ok"),true);
      modal.append(el("h3","",title),el("pre","",copy),row(cancel,ok));
      root.append(modal);
      modal.addEventListener("close",()=>{modal.remove();resolve(modal.returnValue==="ok");},{once:true});
      modal.showModal();
    });
  }
  function updateRefs() {
    referenceList.replaceChildren();
    const none=el("option","","从当前画布选择…");none.value="";referenceList.append(none);
    for (const n of project?.graph?.nodes || []) {
      if (!["image","result"].includes(n.kind) || !n.assetId || isTextCompositeItem(n)) continue;
      const opt=el("option","",n.title || n.name || n.id);opt.value=n.id;referenceList.append(opt);
    }
  }
  async function choose(value) {
    const revision=++selectionVersion;
    needsReference=!!value;
    save();
    if(previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl=null;ref=null;
    referenceBox.replaceChildren(el("span","",value?"正在读取…":"可选商品原图"));
    if (!value || value.file) referenceList.value="";
    if (!value) return;
    const blob=value.file || await action("blob",value);
    if (revision!==selectionVersion) return;
    if (!blob?.size || blob.size>32*1024*1024 || !/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) {
      referenceBox.textContent="素材不可用"; throw Error("请使用 32 MiB 以内的 PNG、JPEG、WebP 或 GIF。");
    }
    const img=el("img");
    previewUrl=URL.createObjectURL(blob);
    img.src=previewUrl;
    await img.decode();
    if (revision!==selectionVersion)return;
    ref=value;
    img.alt=value.file?.name || value.name || "商品原图";
    referenceBox.replaceChildren(img,el("small","",img.alt+" · "+img.naturalWidth+" × "+img.naturalHeight));
  }
  function edit(rows,info="") {
    shots=rows.map(({title,prompt,ratio,selected})=>({title,prompt,ratio,selected:selected!==false}));
    applied=info;
    renderPlan();save();
  }
  function renderPlan() {
    board.replaceChildren();
    if(!shots.length) return;
    const tally=el("span","ha-note");
    const bulk=select([["","统一画幅"],...RATIOS.map(r=>[r,r])],"");
    bulk.onchange=()=>{if(bulk.value){shots.forEach(s=>{if(s.selected)s.ratio=bulk.value;});renderPlan();save();}};
    const count=()=>{tally.textContent=`已选 ${shots.filter(x=>x.selected).length} / ${shots.length} 个镜头`;};
    count();
    board.append(row(el("h3","","02  核对镜头"),tally,bulk,button("加一张",()=>{
      if(shots.length>=listSize) throw Error("每批最多 20 张。");
      edit([...shots,{title:"新镜头",ratio:"1:1",prompt:""}],applied);
    })));
    if(applied)board.append(el("p","ha-note",applied));
    for (const [i,s] of shots.entries()){
      const card=el("div","ha-shot");
      const tick=input("","checkbox");tick.checked=s.selected;
      tick.setAttribute("aria-label","选取镜头 "+(i+1));
      tick.onchange=()=>{s.selected=tick.checked;count();save();};
      const name=input(s.title);
      name.maxLength=60;name.setAttribute("aria-label","镜头名称 "+(i+1));
      name.oninput=()=>{s.title=name.value;save();};
      const ratio=select(RATIOS.map(r=>[r,r]),s.ratio);
      ratio.setAttribute("aria-label","镜头画幅 "+(i+1));
      ratio.onchange=()=>{s.ratio=ratio.value;save();};
      const prompt=el("textarea");prompt.maxLength=4000;prompt.value=s.prompt;
      prompt.setAttribute("aria-label","镜头提示词 "+(i+1));
      prompt.oninput=()=>{s.prompt=prompt.value;save();};
      const duplicate=button("复制",()=>{if(shots.length>=listSize)throw Error("请分批生成。");shots.splice(i+1,0,{...s});renderPlan();save();});
      const remove=button("移除",()=>{shots.splice(i,1);renderPlan();save();});
      card.append(row(tick,name,ratio,duplicate,remove),prompt);
      board.append(card);
    }
    board.append(row(button("核对并生成",()=>submit("generate"),true),button("保存为模板",()=>{
      const name=brief.value.trim().slice(0,24) || shots[0].title;if(!name?.trim())return;
      const key="huajing.assistant.templates.v1";
      const templates=JSON.parse(localStorage.getItem(key)||"[]");
      const next=[{name:name.trim(),shots,brief:brief.value},...templates.filter(t=>t.name!==name.trim())].slice(0,30);
      localStorage.setItem(key,JSON.stringify(next));loadTemplates();status("已保存到本机模板。");
    }),button("清空计划",()=>edit([]))));
  }
  let templatesBox;
  function loadTemplates(){
    const templates=JSON.parse(localStorage.getItem("huajing.assistant.templates.v1")||"[]");
    const menu=select([["","我的模板"],...templates.map((v,i)=>[String(i),v.name])],"");
    menu.onchange=()=>{if(menu.value){const t=templates[+menu.value];brief.value=t.brief;edit(t.shots,"来自模板 · "+t.name);menu.value="";}};
    templatesBox.replaceChildren(menu);
  }

  function updateBrands() {
    const opts=[["","不使用品牌资料"],...brands.map((b,i)=>[String(i),b.name])];
    const menu=select(opts,theme);menu.setAttribute("aria-label","品牌空间");
    menu.onchange=()=>{theme=menu.value;save();status("品牌设置用于下次拆解。请核对现有提示词。");};
    brandList.replaceChildren(menu);
  }
  function buildBrands() {
    const details=el("details","ha-card");
    details.append(el("summary","","品牌资料 · 本机保存"));
    const fields=[["name","品牌名称"],["palette","品牌色 / HEX"],["font","字体与版式"],["style","视觉风格"],["copy","常用文案"],["lock","禁止修改区域"]];
    const controls={};
    for (const [key,label] of fields) {
      const box=input();box.maxLength=100;controls[key]=box;details.append(field(label,box));
    }
    const logo=input("","file");logo.accept="image/png,image/jpeg,image/webp";
    details.append(field("Logo（本地排版用）",logo));
    const load=()=>{const current=brands[theme]; for (const [key] of fields) controls[key].value=current?.[key]||"";logo.value="";};
    brandList.onchange=load;load();
    details.append(row(button("保存品牌",async()=>{
      const b=Object.fromEntries(fields.map(([key])=>[key,controls[key].value.trim()]));
      if(!b.name)throw Error("请输入品牌名称。");
      b.logo=brands.find(x=>x.name===b.name)?.logo || null;
      if(logo.files[0]) b.logo=await action("favorite",{file:logo.files[0],name:b.name+" Logo",tags:["品牌标识"]});
      brands=[b,...brands.filter(x=>x.name!==b.name)];theme="0";
      localStorage.setItem(BRAND_KEY,JSON.stringify(brands));updateBrands();save();status("品牌资料已保存，Logo 不上传给模型。");
    }),button("删除品牌",async()=>{
      if(!brands[theme] || !await confirm("删除本机品牌资料",brands[theme].name+" 的独立收藏素材将保留。","删除"))return;
      brands.splice(+theme,1);theme="";localStorage.setItem(BRAND_KEY,JSON.stringify(brands));updateBrands();load();save();
    })));
    return details;
  }
  function description(){
    const b=brands[theme];
    if(!brief.value.trim())throw Error("请先填写设计需求。");
    const style=b && [b.name,b.palette,b.style,b.font,b.copy,b.lock && "禁止改动"+b.lock].filter(Boolean).join(" · ");
    return brief.value.trim()+(style?"\n品牌规范："+style:"");
  }
  async function submit(intent) {
    if(busy)return;
    if(needsReference && !ref)throw Error("请重新选择原图，或点击「移除原图」确认只使用文字。");
    const text=intent==="plan", briefText=text?description():brief.value.trim();
    const rows=text?[]:validateShots(shots.filter(x=>x.selected));
    const providerId=text?"gemini":provider.value;
    const summary=text?planningPrompt(briefText,!!ref):rows.map((s,i)=>`${i+1}. ${s.title}  /  ${s.ratio}\n${s.prompt}`).join("\n\n");
    const label=text?"发送 1 次策划请求":`确认生成 · ${rows.length} 次`;
    const file=ref?.file?.name || ref?.name || "无";
    const reference=ref;
    busy=true;
    try {
      if(!await confirm(label,`平台  ${PROVIDERS[providerId]}\n参考图  ${file}\n上传文件会保存在本地收藏中。将消耗平台额度，实际费用以平台为准。\n\n${summary}`,label))return;
      status("正在创建独立画布并登记任务…");
      const run=await action("start",{intent,brief:briefText,reference,provider:providerId,shots:rows,confirmed:true});
      if(!run?.batchRunId)throw Error("未能确认任务，请先检查历史。");
      await listHistory(run.batchRunId);
      const issue=run.items.some(i=>["submission-unknown","failed","paused"].includes(i.stage));
      status(issue?"部分任务未确认或已暂停，请核对任务记录和原会话。":"已登记任务，回传后可在下方筛选成片。",issue);
      detail.scrollIntoView({block:"start"});
    } finally {busy=false;}
  }
  async function listHistory(id) {
    runs=await action("history");
    const menu=select([["","查看最近任务"],...runs.map(r=>[r.batchRunId,new Date(r.createdAt).toLocaleString("zh-CN")+" · "+r.title])],id||currentId);
    menu.setAttribute("aria-label","创作记录");
    menu.onchange=()=>{if(menu.value)refresh(menu.value).catch(e=>status(e.message,true));};
    recent.replaceChildren(menu,button("刷新",()=>refresh(currentId||runs[0]?.batchRunId,true)));
    if (id || currentId || runs[0]) await refresh(id || currentId || runs[0].batchRunId,true);
  }
  async function refresh(id,force=false) {
    if (!id || !root.isConnected)return;
    clearTimeout(timer);
    if (currentId!==id) {selected.clear();lastRender="";currentId=id;}
    const run=await action("refresh",{id});
    if (!root.isConnected || currentId!==id)return;
    active=run;
    const signature=JSON.stringify(run.items);
    if (force || signature!==lastRender) {drawRun(run);lastRender=signature;}
    if (run.status==="running") timer=setTimeout(()=>refresh(id).catch(e=>status(e.message,true)),3500);
  }

  function drawRun(run) {
    releaseImages();
    const done=run.items.filter(i=>i.stage==="completed").length;
    detail.replaceChildren(row(el("h3","",run.title),button("打开画布",()=>action("open",{projectId:run.projectId}))));
    detail.append(el("p","ha-note",`${PROVIDERS[run.provider]} · 已保存 ${done} / ${run.items.length} · 中断后只查询状态，不自动重发。`));
    const progress=el("progress");progress.max=run.items.length;progress.value=done;detail.append(progress);
    for (const item of run.items) {
      const itemRow=row(el("strong","",item.title),el("span","ha-note",STAGES[item.stage]||item.stage));
      if(run.intent==="generate")itemRow.append(button("作为新分支",async()=>{
        await choose(run.reference);brief.value=run.brief;edit([item],"沿用此镜头，确认后新建画布。");board.scrollIntoView();
      }));
      detail.append(itemRow);
      if(item.error) detail.append(el("p","ha-note",item.error));
      if (item.reply) detail.append(el("p","ha-note",run.proposal?.analysis || item.reply.slice(0,2000)));
      if (run.planError)detail.append(el("p","ha-note",run.planError));
      if (run.proposal)detail.append(button("载入方案并编辑",async()=>{
        await choose(run.reference);brief.value=run.brief;edit(run.proposal.shots,run.proposal.analysis);board.scrollIntoView();
      },true));
      for(const assetId of item.outputAssetIds) {
        const img=el("img","ha-thumb");img.alt=item.title;img.loading="lazy";
        const pick=input("","checkbox");pick.checked=selected.has(assetId);
        pick.onchange=()=>{if(pick.checked)selected.add(assetId);else selected.delete(assetId);};
        const check=el("label","ha-row");check.append(pick,"选取");
        const actions=row(check,button("对比与排版",()=>openProof({doc,root,action,assetId,run,brand:brands[theme],name:item.title})),
          button("精修",()=>action("refine",{id:run.batchRunId,assetId})));
        if (run.reference) actions.append(button("AI 核对",async()=>{
          if(busy || !await confirm("Gemini 商品核对","向 Gemini 发送原图与候选成片，预计消耗 1 次对话额度。\n"+REVIEW_PROMPT,"确认核对"))return;
          busy=true;
          try {
            const next=await action("review",{id:run.batchRunId,assetId,confirmed:true});
            await listHistory(next.batchRunId);
          } finally {busy=false;}
        }));
        detail.append(img,actions);
        action("blob",{assetId}).then(blob=>showImage(img,blob)).catch(()=>{img.alt="图片不可用，请检查原画布";});
      }
    }
    if(done && run.intent==="generate") {
      const exportMode=select([["directory","文件夹"],["zip","ZIP 压缩包"]],"directory");
      detail.append(row(exportMode,button("导出选中成品",async()=>{
        if(!selected.size)throw Error("请先勾选成片。");
        const result=await action("export",{id:run.batchRunId,ids:[...selected],mode:exportMode.value});
        status(result.status==="cancelled"?"已取消导出。":`已导出 ${result.itemCount} 张。`);
      },true)));
    }
  }

  function init() {
    root=el("section","ha-studio");
    editor=el("div","ha-left");detail=el("div","ha-log");recent=el("div","ha-row");
    feedback=el("div","ha-feedback");feedback.role="status";
    const right=el("aside","ha-card ha-side");
    right.append(el("h3","","任务与成片"),recent,detail);
    detail.textContent="确认方案后，可在这里查看进度、比较成片与导出。";
    root.append(feedback,editor,right);
    let draft={};
    try {draft=JSON.parse(localStorage.getItem(DRAFT_KEY)||"{}");brands=JSON.parse(localStorage.getItem(BRAND_KEY)||"[]");} catch {}
    theme=draft.theme || "";
    brief=el("textarea","ha-brief");brief.maxLength=1500;brief.placeholder=EXAMPLE;brief.value=draft.brief || "";
    brief.oninput=save;
    provider=select(Object.entries(PROVIDERS),draft.provider || "gemini");provider.onchange=save;
    const file=input("","file");file.accept="image/png,image/jpeg,image/webp,image/gif";file.hidden=true;
    file.onchange=()=>{if(file.files[0])choose({file:file.files[0]}).catch(e=>status(e.message,true));file.value="";};
    referenceList=el("select");referenceList.setAttribute("aria-label","画布素材");
    referenceList.onchange=()=>{
      const n=project?.graph.nodes.find(x=>x.id===referenceList.value);
      choose(n?{projectId:project.id,nodeId:n.id,assetId:n.assetId,name:n.title||"画布原图"}:null).catch(e=>status(e.message,true));
    };
    needsReference=!!draft.hadReference;
    referenceBox=el("div","ha-source",needsReference?"此草稿之前选择了商品图，请重新选择或移除原图。":"拖入商品图，或从当前画布选择");
    referenceBox.ondragover=e=>e.preventDefault();
    referenceBox.ondrop=e=>{e.preventDefault();e.stopPropagation();const f=e.dataTransfer.files[0];if(f)choose({file:f}).catch(err=>status(err.message,true));};
    const source=el("div","ha-card");
    source.append(row(el("h3","","01  设计需求"),button("试用示例",()=>{brief.value=EXAMPLE;save();}),button("上传原图",()=>file.click()),file),
      referenceBox,row(referenceList,button("移除原图",()=>choose(null))),field("商品、风格与出图数量",brief));
    brandList=el("div");templatesBox=el("div");loadTemplates();updateBrands();
    advanced=input("","checkbox");advanced.checked=!!draft.advanced;
    const mode=el("label","ha-row");mode.append(advanced,"专业模式");
    const extras=buildBrands();
    advanced.onchange=()=>{extras.hidden=!advanced.checked;save();};extras.hidden=!advanced.checked;
    source.append(row(field("生图平台",provider),field("品牌资料",brandList),templatesBox),mode,extras);
    const presets=row(button("电商套图",()=>edit(localPlan(description(),!!ref,true),"电商套图 · 固定六张，可逐张修改")),
      button("本地拆解",()=>edit(localPlan(description(),!!ref),"本地规则生成，可修改镜头和画幅。"),true),
      button("Gemini 看图策划",()=>submit("plan")));
    source.append(presets,el("small","ha-note","本地拆解不联网。提交前请检查原图与提示词，草稿重启后需重选原图。"));
    board=el("div","ha-plan");
    editor.append(source,board);
    edit(draft.shots || [], draft.applied || "");
  }
  function mount(host,current,isOpen) {
    if(!isOpen)return;
    if(!root)init();
    if(project!==current){project=current;updateRefs();}
    if(host.firstChild===root)return;
    host.replaceChildren(root);updateRefs();listHistory().catch(e=>status(e.message,true));
  }
  function unmount() {
    clearTimeout(timer);releaseImages();
    if(root?.isConnected)root.remove();
  }
  return {mount,unmount};
}
