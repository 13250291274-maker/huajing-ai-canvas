'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('../renderer/canvas/uploadDedupePolicy.js');
const policy = globalThis.__jsbUploadDedupePolicy;
test('same name, length, head and tail must not drop different PNG data', () => {
  const pair = ['a','b'].map(c => ({name:'ref.png',mimeType:'image/png',base64:'A'.repeat(48)+c.repeat(64)+'B'.repeat(48)}));
  const ledger = policy.createDeliveryLedger(pair);
  assert.equal(ledger.next().length,2);
  ledger.markDelivered([pair[1]]);
  ledger.markDelivered([pair[1]]);
  assert.deepEqual(ledger.next(),[pair[0]]);
});
test('roles retain intentionally identical images and separate retries', () => {
  const input = {name:'file',base64:'Zm9v'};
  const ledger = policy.createDeliveryLedger([input,input]);
  const [one,two]=ledger.next();
  ledger.markDelivered([one,one]);
  assert.deepEqual(ledger.next(),[two]);
  assert.equal(ledger.deliveredCount(),1);
});
require('../renderer/canvas/mediaTransfer.js');
const media=globalThis.__hjMedia;
test('concurrent reference preparation preserves roles, byte fidelity and order',async()=>{
  const inputs=Array.from({length:10},(_,i)=>({node:{kind:'image',assetId:String(i)},edgeId:'e'+i,label:'item'}));
  const slots=media.slots(inputs,null,{order:['e2','e0'],roles:{e2:'主体'}});
  let busy=0, high=0;
  const files=await media.prepare(slots,{mode:'original'},async id=>{
    busy++;high=Math.max(high,busy);
    await new Promise(r=>setTimeout(r,id==='2'?10:1));busy--;
    return new Blob([id],{type:'image/png'});
  });
  assert.equal(high,2);assert.equal(files[0].role,'主体');
  assert.deepEqual(files.map(f=>atob(f.base64)),['2','0','1','3','4','5','6','7','8','9']);
  assert.equal(new Set(files.map(f=>f.sha256)).size,10);
  assert.equal(new Set(files.map(f=>f.name)).size,10);
  assert.equal(files[0].originalHash,files[0].sha256);
  assert.equal(media.slots(inputs,[],{}).length,0);
});
test('oversubscribed or cancelled reference run cannot dispatch',async()=>{
  await assert.rejects(media.prepare([{assetId:'missing'}],{},async()=>null),/找不到/);
  await assert.rejects(media.prepare([{assetId:'cancelled'}],{},()=>null,()=>{},()=>false),/取消/);
});
test('template preflight reports conflicting modes, references, and unfilled values',()=>{
  assert.equal(media.checkPrompt('图 3 白底图 室内场景 只要文字 {{品牌}}',2,'image').length,4);
  assert.deepEqual(media.checkPrompt('图1只保留商品，图2提供背景',2,'text'),[]);
});
test('staged file identity stays local, lost canvas ACK replays the same results and snapshot',async()=>{
  const vm=require('node:vm');
  const env=await require('./fixtures/gemini-harness.cjs').create({failAck:true});
  const ctx=env.context;
  vm.runInContext("geminiBrowserRuns.clear()",ctx);
  const scope=ctx.pendingScopes.get('p:t');
  delete scope.geminiBrowser;
  scope.snapshot=media.snapshot({},"本轮历史文字",[{role:"主角"}],"gemini","image");
  const source={id:7,url:'https://gemini.google.com/app/session'};
  Object.assign(ctx,{senderMayReportTask:()=>true,tabRegistry:{updateConversation(){}}});
  const candidates=[{mimeType:'image/png',sourceKind:'website'},{mimeType:'image/png',sourceKind:'pixels'}];
  const blobs=new WeakMap(candidates.map((c,i)=>[c,new Blob([String(i)],{type:c.mimeType})]));
  ctx.__hjSpool={blobFor:x=>blobs.get(x)};
  const message={type:'TASK_RESULT',projectId:'p',taskId:'t',runId:'r',deliveryId:'delivery',images:candidates,
    conversationUrl:source.url,imageResultExpected:true,responseText:''};
  assert.equal(await ctx.handlePageTaskMessage({...message,images:[{...candidates[0]}]},source,{}),false);
  await assert.rejects(ctx.handlePageTaskMessage(message,source,{}));
  assert.equal(env.assets.length,2);
  assert.equal(await ctx.handlePageTaskMessage(message,source,{}),true);
  assert.equal(env.assets.length,2);
  const results=env.project.graph.nodes.filter(x=>x.kind==='result');
  assert.equal(results.length,2);
  assert.equal(results[0].generationSnapshot.prompt,"本轮历史文字");
  assert.equal(results[1].resultIndex,1);
  assert.equal(results[1].sourceKind,'pixels');
});
test('bound tab, run, confirmed conversation and delivery enforce isolation',async()=>{
  const vm=require('node:vm');
  const js=require('node:fs').readFileSync('renderer/canvas/background.js','utf8');
  const k='p:t', scope={runId:'r',boundTab:5,confirmedUrl:'https://www.chatopens.net/c/a',pinnedDelivery:'D'};
  const ctx={pendingScopes:new Map([[k,scope]]),tabRegistry:{taskTabs:new Map(),ownsTab:()=>true},
    providerIdForUrl:()=> 'chatopens',expectedAiConversationMatches:(a,b)=>a===b};
  const testSender=vm.runInNewContext('('+js.slice(js.indexOf('async function senderMayReportTask'),js.indexOf('async function handleAspectVariantMessage')).trim()+')',ctx);
  const msg={type:'HJ_STAGE',deliveryId:'D',runId:'r'}, tab={url:scope.confirmedUrl,id:5};
  assert.equal(await testSender(msg,tab,k),true);
  for (const wrong of [{id:8},{url:'https://www.chatopens.net/c/b'},{url:'https://www.chatopens.vip/c/a'}]){
    assert.equal(await testSender(msg,{...tab,...wrong},k),false);
  }
  for(const changed of [{runId:'other'},{deliveryId:'stale'}])assert.equal(await testSender({...msg,...changed},tab,k),false);
});
test('shared asset in two ordered positions only needs one read, without deleting the second position',async()=>{
  let reads=0;
  const files=await media.prepare([{assetId:'A',id:'e1',role:'构图'},{assetId:'A',id:'e2',role:'色调'}],{},async()=>{
    reads++;return new Blob(['fixture'],{type:'image/png'});
  });
  assert.equal(reads,1);
  assert.deepEqual(files.map(f=>f.role),['构图','色调']);
  assert.equal(files[0].sha256,files[1].sha256);
});
test('ratio variant reuses an already saved file after a missing canvas receipt',async()=>{
  const vm=require('node:vm');
  const js=require('node:fs').readFileSync('renderer/canvas/background.js','utf8');
  const env=await require('./fixtures/gemini-harness.cjs').create({failAck:true});
  const ctx=env.context;
  vm.runInContext(js.slice(js.indexOf('async function handleAspectVariantMessage'),js.indexOf('async function handlePageTaskMessage')),ctx);
  const key='p:variant-1',meta={parentTaskId:'t',ratio:'3:4'};
  Object.assign(ctx,{senderMayReportTask:()=>true,advance:q=>q,COMPLETED_HISTORY_LIMIT:10,
    queue:{running:[key],waiting:[],failed:{},completed:[]}});
  ctx.pendingScopes.set(key,{runId:'r',snapshot:{prompt:'比例测试',ratio:meta.ratio}});
  ctx.aspectVariantTasks.set(key,meta);
  const message={type:'TASK_RESULT',projectId:'p',taskId:'variant-1',runId:'r',deliveryId:'variant-d',
    images:[require('./fixtures/gemini-harness.cjs').image]};
  const run=()=>ctx.handleAspectVariantMessage(message,{url:'https://gemini.google.com/app/session'},key,meta);
  assert.equal(await run(),false);
  assert.equal(await run(),true);
  assert.equal(env.assets.length,1);
  assert.equal(env.project.graph.nodes.at(-1).generationSnapshot.ratio,'3:4');
  assert.equal(ctx.queue.running.length,0);
});
test('transparent input defaults to byte-identical original; optional downscale only changes the transmitted PNG',async()=>{
  const blob=new Blob([new Uint8Array(1024)],{type:'image/png'});
  const original=await media.processBlob(blob,'original');
  assert.equal(original.size,1024);assert.equal(original.sha256,original.originalHash);
  global.createImageBitmap=async()=>({width:4096,height:2048,close(){}});
  global.OffscreenCanvas=class {
    constructor(w,h){this.width=w;this.height=h;}
    getContext(){return {drawImage(){}};}
    async convertToBlob({type}){return new Blob([new Uint8Array(64)],{type});}
  };
  try{
    const copy=await media.processBlob(blob,'draft');
    assert.equal(copy.mimeType,'image/png');
    assert.equal(copy.dimensions,'4096×2048 → 1024×512');
    assert.equal(copy.originalHash,original.sha256);assert.equal(copy.size,64);
    assert.equal(blob.size,1024);
  }finally{delete global.createImageBitmap;delete global.OffscreenCanvas;}
});
