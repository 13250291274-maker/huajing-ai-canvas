import {validateShots, planningPrompt, parsePlanReply, REVIEW_PROMPT, PROVIDERS} from "../domain/assistantPlan.mjs";
import {safeProductSlug} from "../domain/recipeBatchPlanner.mjs";

const SOURCE = "assistant-v3";
const outstanding = new Set(["queued","running","submitting","submission-unknown"]);
export function createAssistantService({db,production,reader}) {
  const store=db.recipeStore;
  let busy=false;
  const checking=new Map();
  const update=(id,item,patch)=>store.updateRecipeBatchItem(id,item.itemId,patch);
  async function history() {
    return (await store.listRecipeBatchRuns()).filter(r=>r.origin===SOURCE);
  }
  async function read(id) {
    const run=await store.getRecipeBatchRun(id);
    if (run?.origin!==SOURCE) throw Error("找不到这次创作。");
    return {...run,items:await store.listRecipeBatchItems(id)};
  }
  async function start({intent="generate",brief="",provider,reference,shots,comparison,confirmed=false}) {
    if (busy) throw Error("正在创建任务，请稍候。");
    if (!confirmed || !["plan","generate","review"].includes(intent)) throw Error("请先确认任务计划。");
    if (!Object.hasOwn(PROVIDERS,provider) || (intent!=="generate" && provider!=="gemini")) throw Error("请确认平台。");
    busy=true;
    try {
      const text=intent!=="generate";
      const rows=text ? [{title:intent==="plan"?"商品分析与策划":"商品一致性检查",ratio:"auto",
        prompt:intent==="plan"?planningPrompt(brief,!!reference):REVIEW_PROMPT}] : validateShots(shots);
      if (intent==="review" && (!comparison || !reference)) throw Error("核对需要原图和成片。");
      const refs=[];
      for (const input of [reference,intent==="review"?comparison:null].filter(Boolean)) {
        refs.push(await production.resolveRef(input));
      }
      const id="assistant-"+crypto.randomUUID();
      const title=(text?rows[0].title:"套图")+" · "+(brief.trim().slice(0,32)||rows[0].title);
      const bindings=await production.prepare({title,shots:rows,refs,operationKey:id,provider,text});
      const now=Date.now();
      const run={origin:SOURCE,batchRunId:id,recipeId:id,intent,provider,brief:brief.slice(0,1500),title,
        projectId:bindings[0].projectId,reference:refs[0] || null,totalItems:rows.length,
        status:"running",createdAt:now,updatedAt:now};
      const items=rows.map((row,i)=>{
        const itemId="shot-"+(i+1);
        return {...row,...bindings[i],key:JSON.stringify([id,itemId]),batchRunId:id,itemId,order:i+1,
          stage:"pending",outputAssetIds:[],updatedAt:now};
      });
      // Persist each run binding before any external action. Recovery never calls dispatch.
      await store.createRecipeBatchRun(run,items);
      for (const item of items) {
        await update(id,item,{stage:"submitting"});
        const response=await production.dispatch(item);
        await update(id,item,{stage:response.status,error:response.error || null});
        if (response.status!=="queued") {
          for (const later of items.slice(item.order)) await update(id,later,{stage:"paused",error:"前序任务未确认，本项未发送。"});
          break;
        }
      }
      return await read(id);
    } finally { busy=false; }
  }
  async function reconcile(id) {
    const run=await read(id);
    if (busy) return run;
    const project=await reader.queryProject(run.projectId);
    for (const item of run.items) {
      if (item.stage==="pending") {
        await update(id,item,{stage:"paused",error:"任务创建中断，本项未提交。"});
        continue;
      }
      if (!outstanding.has(item.stage) && !(item.restorePaused && item.stage==="paused")) continue;
      const result=await production.inspect(item,project,run.intent!=="generate");
      const patch={stage:result.status,error:result.error || null};
      if (result.reply) patch.reply=result.reply;
      if (result.outputAssetIds) patch.outputAssetIds=result.outputAssetIds;
      if (item.stage!==patch.stage || item.error!==patch.error) await update(id,item,patch);
    }
    const items=await store.listRecipeBatchItems(id);
    const status=items.every(x=>x.stage==="completed") ? "completed" :
      items.some(x=>["queued","running"].includes(x.stage)) ? "running" : "paused";
    if (run.status!==status) await store.updateRecipeBatchRun(id,{status});
    const result={...run,status,items};
    if (run.intent==="plan" && items[0].reply) {
      try { result.proposal=parsePlanReply(items[0].reply); }
      catch(error) { result.planError=error.message; }
    }
    return result;
  }
  function refresh(id) {
    if (!checking.has(id)) checking.set(id,reconcile(id).finally(()=>checking.delete(id)));
    return checking.get(id);
  }
  async function output(id,assetId) {
    const run=await read(id);
    const item=run.items.find(i=>i.outputAssetIds.includes(assetId));
    if (!item) throw Error("该成片不属于当前批次。");
    const project=await reader.queryProject(run.projectId);
    const node=project?.graph?.nodes.find(n=>n.kind==="result" && n.assetId===assetId && n.runId===item.runId && n.taskId===item.taskId);
    if (!node) throw Error("成片已变化，请在画布中检查。");
    return {projectId:run.projectId,nodeId:node.id,assetId,name:item.title};
  }
  async function exportSelected(id,selected,mode) {
    const run=await read(id);
    const ids=new Set(selected);
    const items=[];
    for (const item of run.items) {
      const outputAssetIds=item.outputAssetIds.filter(a=>ids.has(a));
      for (const assetId of outputAssetIds) await output(id,assetId);
      if (outputAssetIds.length) items.push({...item,productDir:safeProductSlug(item.title),outputAssetIds});
    }
    return production.exportImages({items,outputName:run.title,mode,grouping:"flat"});
  }
  return {start,refresh,history,output,exportSelected};
}
