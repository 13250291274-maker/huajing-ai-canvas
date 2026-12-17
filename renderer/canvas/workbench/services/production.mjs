import { readBlobFingerprint } from "../domain/assetCatalog.mjs";
import { createExportPlan } from "../domain/exportPlanner.mjs";
import { createExportJobService } from "./exportJobService.mjs";
import { assertNotTextCompositeForAI } from "../domain/textLayer.mjs";
import { PROVIDERS, validateShots, RATIOS } from "../domain/assistantPlan.mjs";

export function createProduction({db, reader, batches, sendMessage, preferences, bridge}) {
  const store = db.collectionStore;
  async function sourceBlob(ref) {
    if (!ref?.assetId) throw Error("请先选择原图。");
    if (ref.favoriteId) {
      const meta = await store.getFavorite(ref.favoriteId);
      if (!meta || meta.sha256 !== ref.sha256) throw Error("收藏原图已变化，请重新选择。");
      assertNotTextCompositeForAI(meta);
      return store.loadFavoriteBlob(ref.favoriteId);
    }
    return reader.loadAsset(ref.assetId);
  }

  async function importFile(file, name=file.name, tags=["工作台导入"]) {
    if (!(file instanceof Blob) || !/^image\/(png|jpeg|webp|gif)$/.test(file.type) || !file.size || file.size>32*1024*1024) {
      throw Error("请选择 32 MiB 以内的 PNG、JPEG、WebP 或 GIF。");
    }
    const {size,sha256,mimeType} = await readBlobFingerprint(file);
    const existing = (await store.findFavoritesByHash(sha256)).find(f=>f.mimeType===mimeType && f.size===size);
    const id = existing?.id || "favorite-"+crypto.randomUUID();
    const timestamp=Date.now();
    const meta=existing || await store.createFavorite({id,assetId:id,name:name || "商品原图",type:"image",
      size,sha256,mimeType,sourceRefs:[],tags,savedAt:timestamp,updatedAt:timestamp},file);
    if (!tags.includes("文字合成")) assertNotTextCompositeForAI(meta);
    return {assetId:meta.assetId, favoriteId:meta.id, name:meta.name, sha256};
  }

  async function resolveRef(input) {
    if (!input) return null;
    assertNotTextCompositeForAI(input);
    if (input.file) return importFile(input.file);
    if (input.favoriteId || input.origin==="favorite") {
      const meta=await store.getFavorite(input.favoriteId || input.id);
      if (!meta || (input.sha256 && input.sha256!==meta.sha256)) throw Error("收藏原图已变化。");
      assertNotTextCompositeForAI(meta);
      return {assetId:meta.assetId, favoriteId:meta.id, name:meta.name, sha256:meta.sha256};
    }
    const project=await reader.queryProject(input.projectId || undefined);
    const node=project?.graph?.nodes?.find(n=>["image","result"].includes(n.kind) && n.assetId===(input.sourceAssetId || input.assetId)
      && (!(input.nodeId || input.resultId) || n.id===(input.nodeId || input.resultId)));
    if (!node) throw Error("找不到选择的原图，已停止提交。请重新选择素材。");
    assertNotTextCompositeForAI(node);
    return {projectId:project.id,nodeId:node.id,assetId:node.assetId,name:node.title || "画布原图"};
  }

  async function prepare({title,shots,refs=[],operationKey,provider,text=false}) {
    if (provider && !Object.hasOwn(PROVIDERS,provider)) throw Error("请选择可用的生图平台。");
    const rows=validateShots(shots);
    const ids=refs.map(r=>r.favoriteId ? "favorite:"+r.favoriteId : r.assetId);
    const sourceProjectId=refs.find(r=>!r.favoriteId)?.projectId || null;
    if (refs.some(r=>!r.favoriteId && r.projectId!==sourceProjectId)) throw Error("参考图需来自同一画布或独立收藏。");
    const created=await batches.createBatch({
      plan:{valid:true,items:rows.map((s,i)=>({ordinal:i+1,prompt:s.prompt,aspectRatio:s.ratio,
        transparentBackground:shots[i].transparentBackground===true,referenceAssetIds:ids}))},
      projectName:title.trim().slice(0,80),operationKey,sourceProjectId,
      referenceNodes:refs.filter(r=>!r.favoriteId).map(r=>({id:r.nodeId,assetId:r.assetId,title:r.name})),
      favoriteInputs:refs.filter(r=>r.favoriteId).map(r=>({favoriteId:r.favoriteId,name:r.name,sha256:r.sha256}))
    });
    if (created.status!=="created") throw Error("画布创建未确认，未运行任何生成任务。请在批次页查看。");
    const items=await batches.listBatchItems(created.batchId);
    if (items.length!==rows.length || items.some((item,i)=>!item.taskId || item.ordinal!==i+1)) throw Error("画布任务与计划不一致，已停止。");
    if (provider) {
      const settings={};
      for (const {taskId} of items) {
        settings["taskAiProvider:"+taskId]=provider;
        if (provider==="gemini") settings["taskGeminiOutput:"+taskId]=text ? "text" : "image";
      }
      await preferences.set(settings);
      const written=await preferences.get(Object.keys(settings));
      if (Object.keys(settings).some(key=>written?.[key]!==settings[key])) throw Error("平台选择尚未保存，已停止。");
    }
    return items.map(({taskId})=>({taskId,projectId:created.projectId,runId:"run-"+crypto.randomUUID()}));
  }

  async function dispatch({projectId,taskId,runId}) {
    try {
      const reply=await sendMessage({type:"RUN_TASK",projectId,taskId,runId});
      if (reply?.accepted===true) return {status:"queued"};
      if (reply?.accepted===false) return {status:"failed",error:reply.error || "任务被拒绝。"};
    } catch {}
    return {status:"submission-unknown",error:"未收到入队回执，请核对原会话。"};
  }

  async function inspect(binding, project, text=false) {
    const {projectId,taskId,runId}=binding;
    const current=project || await reader.queryProject(projectId);
    if (!current || current.id!==projectId) return {status:"submission-unknown",error:"未找到对应画布。"};
    const nodes=current.graph.nodes.filter(n=>n.taskId===taskId && n.runId===runId);
    const images=nodes.filter(n=>n.kind==="result" && n.assetId);
    const reply=nodes.find(n=>n.kind==="text_result" && n.text)?.text;
    if (text && reply) return {status:"completed",reply};
    if (!text && images.length) return {status:"completed",outputAssetIds:images.map(n=>n.assetId)};
    const state=await db.queryTaskRun({projectId,taskId,runId});
    if (["queued","running"].includes(state.status)) return {status:state.status};
    if (state.status==="failed") return {status:"failed",error:"生成失败，请打开画布核对原任务。"};
    return {status:"submission-unknown",error:reply ? "本次收到文字，请打开画布查看。" : "尚未找到本轮成品，请检查原会话。"};
  }

  async function exportImages({items,outputName,mode="directory",grouping="by-product",recipe}) {
    const assets=[],sources=new Map();
    for (const item of items) {
      for (const [i,id] of item.outputAssetIds.entries()) {
        const load=()=>item.localFavorite ? store.loadFavoriteBlob(id) : reader.loadAsset(id);
        const {size,mimeType,sha256}=await readBlobFingerprint(await load());
        const assetId="asset-"+crypto.randomUUID();
        assets.push({assetId,size,mimeType,sha256,productDir:item.productDir,title:item.productDir,
          fileName:`${String(item.order).padStart(2,"0")}-${item.productDir}-${i+1}`,prompt:item.resolvedPrompt});
        sources.set(assetId,load);
      }
    }
    if (!assets.length) throw Error("请先勾选需要交付的成品。");
    const plan=createExportPlan({exportId:"export-"+crypto.randomUUID(),outputName,mode,grouping,assets,
      includePrompts:recipe?.exportPolicy?.includePrompts===true,selection:{scope:"recipe-batch",ids:assets.map(a=>a.assetId)}});
    if (!plan.valid) throw Error("请检查导出清单。");
    const result=await createExportJobService({bridge,readAsset:id=>sources.get(id)()}).run(plan);
    if (result.status==="failed") throw Error(result.error);
    return {...result,itemCount:assets.length};
  }

  async function submitRecipe({item,recipe,idempotencyKey,batchRun}) {
    const ref=item.reference || await resolveRef({assetId:item.sourceAssetId});
    if (item.fillMode==="smart-pad") {
      const bitmap=await createImageBitmap(await sourceBlob(ref));
      try {
        const {width,height}=item.fissionSpec;
        const canvas=new OffscreenCanvas(width,height);
        const ctx=canvas.getContext("2d");
        ctx.fillStyle="#fff";
        ctx.fillRect(0,0,width,height);
        const scale=Math.min(width/bitmap.width,height/bitmap.height);
        const w=Math.round(bitmap.width*scale),h=Math.round(bitmap.height*scale);
        ctx.drawImage(bitmap,Math.floor((width-w)/2),Math.floor((height-h)/2),w,h);
        const output=await importFile(await canvas.convertToBlob({type:"image/png"}),item.productDir,["本地留白","批次:"+batchRun.batchRunId]);
        return {status:"completed",outputAssetIds:[output.favoriteId],localFavorite:true};
      } finally { bitmap.close(); }
    }
    const ratio=item.fissionSpec ? RATIOS.find(r=>{
      const [x,y]=r.split(":").map(Number);
      return x*item.fissionSpec.height===y*item.fissionSpec.width;
    }) : recipe.generation.aspectRatioEnabled ? recipe.generation.aspectRatio : "auto";
    if (!ratio) throw Error("AI 不支持该自定义比例，建议使用本地留白。");
    const refs=[ref];
    for (const fixed of recipe.generation.fixedFavoriteRefs || []) {
      const favorite=await resolveRef(fixed);
      if (!refs.some(r=>r.favoriteId===favorite.favoriteId)) refs.push(favorite);
    }
    const avoid=recipe.generation.negativePrompt?.trim();
    const [binding]=await prepare({title:recipe.name+"-"+item.productDir,operationKey:idempotencyKey,refs,
      shots:[{title:item.productDir,prompt:item.resolvedPrompt+(avoid?"\n避免："+avoid:""),ratio,transparentBackground:recipe.generation.transparentBackground}]});
    await db.recipeStore.updateRecipeBatchItem(batchRun.batchRunId,item.itemId,binding);
    return {...binding,...await dispatch(binding)};
  }

  return {sourceBlob,importFile,resolveRef,prepare,dispatch,inspect,exportImages,submitRecipe};
}
