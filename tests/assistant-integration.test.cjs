const {test}=require("node:test");
const assert=require("node:assert/strict");
const {IDBFactory,IDBKeyRange}=require("fake-indexeddb");
const mod=name=>import("../renderer/canvas/workbench/"+name+".mjs");
const example="蓝牙耳机，黑金风格，保留产品结构和 Logo，生成五张不同场景的图片，再制作三张竖版宣传图";
async function setup(){
  const lib=await mod("storage/workbenchDb");
  const {createBatchProjectCommandHandler}=await mod("domain/batchProjectCreate");
  const {buildBatchProject}=await mod("domain/batchProjectGraph");
  const {RATIOS}=await mod("domain/assistantPlan");
  const native=lib.createWorkbenchDb({indexedDB:new IDBFactory(),idbKeyRange:IDBKeyRange});
  const tasks=[],projects=new Map(),assets=new Map(),prefs={};
  const reader={queryProject:async id=>projects.get(id),loadAsset:async id=>assets.get(id)?.blob};
  const create=createBatchProjectCommandHandler({isTrustedSliceBatchSender:()=>true,workbenchDb:native,
    database:{projects:{get:async id=>projects.get(id),add:async p=>projects.set(p.id,p)},
      assets:{get:async id=>assets.get(id),bulkAdd:async items=>items.forEach(item=>assets.set(item.id,item))},
      transaction:async (...args)=>args.at(-1)()},
    projectWrites:{run:(id,fn)=>fn()},projectRepository:{loadProject:reader.queryProject,loadAsset:reader.loadAsset},
    buildBatchProject,aspectRatioValues:RATIOS});
  const handlers={WORKBENCH_DB_READ:lib.handleWorkbenchDbReadRequest,WORKBENCH_STUDIO_DB:lib.handleWorkbenchDbRpcRequest,
    WORKBENCH_FAVORITE_BLOB_WRITE:lib.handleWorkbenchFavoriteBlobWriteRequest,WORKBENCH_FAVORITE_BLOB_READ:lib.handleWorkbenchFavoriteBlobReadRequest,
    WORKBENCH_TASK_RUN_QUERY:lib.handleWorkbenchTaskRunQuery};
  const sendMessage=async request=>{
    if(request.type==="RUN_TASK"){tasks.push(request);return {accepted:true,duplicate:false};}
    if(request.type==="WORKBENCH_CREATE_BATCH_PROJECT")return create(request);
    return structuredClone(await handlers[request.type]({request:structuredClone(request),getWorkbenchDb:()=>native,isTrustedSender:()=>true,
      queryTaskRun:async()=>({status:"queued"})}));
  };
  const db=lib.createWorkbenchDbClient({sendMessage});
  const batches=(await mod("services/batchCreateService")).createBatchCreateService({storage:db.batchReader,sendMessage});
  const production=(await mod("services/production")).createProduction({db,reader,batches,sendMessage,
    preferences:{get:async()=>prefs,set:async values=>Object.assign(prefs,values)}});
  const assistant=(await mod("services/assistantService")).createAssistantService({db,production,reader});
  const recipes=(await mod("services/recipeBatchService")).createRecipeBatchService({recipeStore:db.recipeStore,
    submitProductGeneration:production.submitRecipe,inspectGeneration:production.inspect,resolveReference:production.resolveRef});
  return {db,native,lib,production,assistant,recipes,reader,projects,assets,tasks,prefs};
}
test("V3 offline parser handles the eight-shot brief, quantity bounds and untrusted replies",async()=>{
  const {localPlan,parsePlanReply}=await mod("domain/assistantPlan");
  const rows=localPlan(example,true);
  assert.equal(rows.length,8);
  assert.equal(rows.filter(r=>r.ratio==="3:4").length,3);
  assert.equal(new Set(rows.map(r=>r.prompt)).size,8);
  assert.throws(()=>localPlan("生成一百张场景图，21张主图"));
  assert.throws(()=>parsePlanReply('{"shots":[{"ratio":"invalid","prompt":"x"}]}'));
  assert.throws(()=>parsePlanReply('{"shots":[]}'));
  assert.equal(parsePlanReply('{"shots":[{"ratio":"3:4","prompt":"x","commands":["run"]}]}').shots[0].commands,undefined);
});
test("V3 all 18 studio operations cross the real RPC boundary and commit in IndexedDB",async()=>{
  const {db,lib}=await setup();
  const r=db.recipeStore,t=db.textLayerStore,m=db.maintenanceStore;
  const recipe=await r.saveCreationRecipe({recipeId:"recipe-1",name:"图"});
  assert.equal((await r.getCreationRecipe(recipe.recipeId)).revision,1);
  assert.equal((await r.listCreationRecipes()).length,1);
  const batchRunId="batch-test",itemId="item-a";
  const created=await r.createRecipeBatchRun({batchRunId},[{batchRunId,itemId,key:JSON.stringify([batchRunId,itemId])}]);
  assert.equal(created.batchRun.batchRunId,batchRunId);
  assert.equal((await r.getRecipeBatchRun(batchRunId)).batchRunId,batchRunId);
  assert.equal((await r.listRecipeBatchRuns()).length,1);
  assert.equal((await r.updateRecipeBatchRun(batchRunId,{status:"paused"})).status,"paused");
  assert.equal((await r.updateRecipeBatchItem(batchRunId,itemId,{stage:"paused"})).stage,"paused");
  assert.equal((await r.listRecipeBatchItems(batchRunId))[0].stage,"paused");
  assert.ok((await r.deleteCreationRecipe("recipe-1")).deleted);
  const layer=await t.saveTextLayer({layerId:"layer-1",projectId:"project-1",text:"新款"});
  assert.equal((await t.getTextLayer(layer.layerId)).text,"新款");
  assert.equal((await t.listTextLayers()).length,1);
  assert.equal((await t.listTextLayersByProject("project-1")).length,1);
  assert.ok((await t.deleteTextLayer(layer.layerId)).deleted);
  assert.ok((await m.listCleanupInventory()).recipeBatchItems);
  assert.equal((await m.clearThumbnailCache(null)).deleted,0);
  assert.equal((await m.deleteUnselectedRefinementAssets([])).deleted,0);
  for(const trusted of [true,false])assert.equal((await lib.handleWorkbenchDbRpcRequest({isTrustedSender:()=>trusted,getWorkbenchDb:()=>null,
    request:{type:"WORKBENCH_STUDIO_DB",operation:"listTextLayers",unexpected:true}})).accepted,false);
});
const source=()=>({file:new File([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aK0AAAAASUVORK5CYII=","base64")],"product.png",{type:"image/png"})});
test("V3 confirmation, file transfer, 8 references, queue receipts, recovery and run-specific results",async()=>{
  const {assistant,projects,tasks,recipes,prefs,db,reader,production}=await setup();
  const shots=(await mod("domain/assistantPlan")).localPlan(example,true);
  const request={intent:"generate",brief:example,shots,provider:"gemini",reference:source()};
  await assert.rejects(assistant.start(request),/确认/);
  assert.equal(tasks.length,0);
  const run=await assistant.start({...request,confirmed:true});
  assert.equal(tasks.length,8);
  const graph=projects.get(run.projectId).graph;
  assert.equal(graph.edges.length,8);
  assert.equal(graph.nodes.filter(n=>n.kind==="task" && n.aspectRatio==="3:4").length,3);
  assert.equal(prefs["taskGeminiOutput:"+tasks[0].taskId],"image");
  assert.equal((await recipes.listBatches()).length,0);
  graph.nodes.push({kind:"result",assetId:"asset-wrong",taskId:tasks[0].taskId,runId:"run-other"});
  assert.equal((await assistant.refresh(run.batchRunId)).items[0].stage,"queued");
  for(const task of tasks)graph.nodes.push({kind:"result",assetId:"asset-"+task.taskId,taskId:task.taskId,runId:task.runId});
  const restarted=(await mod("services/assistantService")).createAssistantService({db,reader,production});
  const done=await restarted.refresh(run.batchRunId);
  assert.equal(done.status,"completed");
  assert.equal(done.items[0].outputAssetIds.length,1);
  assert.equal(tasks.length,8);
});
test("V3 Gemini analysis only returns an editable proposal, with zero generation submissions",async()=>{
  const {assistant,tasks,projects,prefs}=await setup();
  const run=await assistant.start({intent:"plan",brief:example,confirmed:true,provider:"gemini"});
  assert.equal(prefs["taskGeminiOutput:"+tasks[0].taskId],"text");
  projects.get(run.projectId).graph.nodes.push({...tasks[0],kind:"text_result",text:JSON.stringify({analysis:"测试",shots:[{ratio:"1:1",prompt:"耳机"}]})});
  const proposal=(await assistant.refresh(run.batchRunId)).proposal;
  assert.equal(proposal.shots[0].prompt,"耳机");
  assert.equal(tasks.length,1);
});
test("V3 recipe upload and size fission exercise the real project handler without false completion", async()=>{
  const {recipes,tasks,projects}=await setup();
  const recipe=await recipes.saveRecipe({name:"商品图",generation:{promptTemplate:"白底"}});
  const created=await recipes.createBatch({recipeId:recipe.recipeId,items:[{...source(),sourceName:"耳机.png"}]});
  const id=created.batchRun.batchRunId;
  const result=await recipes.startOrResumeBatch(id);
  assert.equal(result.items[0].stage,"generating");
  assert.equal(tasks.length,1);
  const task=tasks[0],graph=projects.get(task.projectId).graph;
  const image=graph.nodes.find(n=>n.kind==="image");
  graph.nodes.push({...task,id:"result-x",kind:"result",assetId:image.assetId});
  await recipes.refreshPending();
  assert.equal((await recipes.listBatches())[0].items[0].stage,"completed");
  const sizes=await recipes.createSizeFissionBatch({source:{projectId:task.projectId,resultId:"result-x",assetId:image.assetId,width:800,height:800},
    specs:["1:1","3:4","16:9"],fillMode:"ai-outpaint"});
  const started=await recipes.startOrResumeBatch(sizes.batchRun.batchRunId);
  assert.equal(started.batchRun.status,"running",JSON.stringify(started.items.map(x=>x.error)));
  assert.deepEqual(tasks.slice(1).map(t=>projects.get(t.projectId).graph.nodes.find(n=>n.kind==="task").aspectRatio),["1:1","3:4","16:9"]);
  await recipes.restore();
  assert.equal(tasks.length,4);
});

test("V3 interrupted submission pauses later shots and recovery never dispatches",async()=>{
  const {assistant,db,reader,production}=await setup();
  const shots=(await mod("domain/assistantPlan")).localPlan(example,true,true);
  assert.deepEqual(shots.map(x=>x.title),["白底","场景 1","场景 2","细节","卖点","竖版"]);
  let submissions=0;
  production.dispatch=async()=>{submissions++;return {status:"submission-unknown",error:"lost ack"};};
  const run=await assistant.start({shots,brief:example,provider:"gemini",confirmed:true,reference:source()});
  assert.equal(submissions,1);
  assert.equal(run.items[0].stage,"submission-unknown");
  assert.ok(run.items.slice(1).every(item=>item.stage==="paused"));
  const service=(await mod("services/assistantService")).createAssistantService({db,reader,production});
  await Promise.all([service.refresh(run.batchRunId),service.refresh(run.batchRunId)]);
  assert.equal(submissions,1);
});

test("V3 cancelling a waiting product during the first dispatch prevents a later charge",async()=>{
  const {recipes,tasks,db,production}=await setup();
  const recipe=await recipes.saveRecipe({name:"两件",generation:{promptTemplate:"白底"}});
  const created=await recipes.createBatch({recipeId:recipe.recipeId,items:[source(),source()]});
  const id=created.batchRun.batchRunId;
  const second=created.items[1].itemId;
  const service=(await mod("services/recipeBatchService")).createRecipeBatchService({
    recipeStore:db.recipeStore,submitProductGeneration:async args=>{
      if(args.item.order===1)await service.cancelBatchItem(id,second);
      return production.submitRecipe(args);
    }});
  const result=await service.startOrResumeBatch(id);
  assert.equal(tasks.length,1);
  assert.equal(result.items[1].stage,"cancelled");
});

require("../renderer/canvas/canvasV3.js");
const canvas=globalThis.__hjCanvasV3;
test("V3 a 500-node board loads each asset once, with bounded reads and one size update per group",async()=>{
  const nodes=Array.from({length:500},(_,i)=>({id:i,assetId:String(i%100),kind:"image"}));
  let peak=0,active=0,reads=0,writes=0;
  const list=await canvas.loadUnique(nodes,async node=>{
    reads++;active++;peak=Math.max(active,peak);await Promise.resolve();active--;return node.assetId;
  });
  assert.equal(list.length,100);
  assert.equal(reads,100);
  assert.equal(peak,6);
  const project={graph:{nodes}};
  let updated;
  for(const node of nodes)canvas.queueNaturalSize("p",node.assetId,3840,2160,{width:320,height:180},
    async(id,update)=>{writes++;updated=update(project);},()=>true);
  nodes[0].width=640;nodes[0].height=360;
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(writes,1);
  assert.equal(updated.graph.nodes[0].width,640);
  assert.equal(updated.graph.nodes[1].width,320);
  assert.equal(updated.graph.nodes[499].mediaMeta.width,3840);
});

test("V3 summary diagnostics expose only allowlisted counts, never free text or IDs",()=>{
  const summary=canvas.diagnosticSummary({queue:{running:["private"],waiting:["private"],completedCount:"private"},
    entries:[{text:"private"}],failureEntries:[{id:"private"}],
    returnTrace:[{stage:"project-persist",outcome:"error",data:"private"},{stage:"private",outcome:"private"}]});
  assert.equal(summary.returns["project-persist"].error,1);
  assert.equal(summary.queue.running,1);
  assert.equal(summary.failures,1);
  assert.equal(JSON.stringify(summary).includes("private"),false);
});
