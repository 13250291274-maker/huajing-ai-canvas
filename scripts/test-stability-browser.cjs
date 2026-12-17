// Offline fixtures only. Run with Playwright Chromium installed or CHROMIUM_PATH set.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'../renderer/canvas');
const script = name => fs.readFileSync(path.join(root,name), 'utf8');

async function testCanvas(page) {
  for (const name of ['policyUtils.js','slicePolicy.js','sliceBatchPolicy.js','sliceTool.js']) {
    const content = script(name).replace('  global.__jsbSliceTool = api;', '  global.__jsbSliceTool = {...api,createBatchState,stitchBatch};');
    await page.addScriptTag({content});
  }
  const results = await page.evaluate(async () => {
    const policy = window.__jsbSlicePolicy;
    const tool = window.__jsbSliceTool;
    const cases = [];
    for (const [w,h,rows,cols] of [[389,257,2,3],[203,151,2,2],[127,211,4,1],[405,109,1,4],[751,543,4,4]]) {
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d',{willReadFrequently:true});
      const src = ctx.createImageData(w,h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        src.data.set([x%256,y%256,(x*y)%256, (x+y)%11 ? 255 : 0], (y*w+x)*4);
      }
      ctx.putImageData(src,0,0);
      const original = ctx.getImageData(0,0,w,h).data;
      const source = {src:canvas.toDataURL(),title:'test.png'};
      const rendered = await tool.renderSlices(source,rows,cols,undefined,true);
      const tiles = [];
      for (const {rect,blob} of rendered.files) {
        const image = await createImageBitmap(blob);
        tiles.push({...rect,rect,image,resultWidth:image.width,resultHeight:image.height});
      }
      const layout = policy.buildOverlapLayout(tiles,{sourceWidth:w,sourceHeight:h,rows,cols,padding:rendered.padding});
      if (!layout.ok || layout.width !== w || layout.height !== h) throw Error(JSON.stringify(layout));
      ctx.clearRect(0,0,w,h);
      for (const [i,place] of layout.tiles.entries()) {
        policy.drawOverlapTile(ctx,tiles[i].image,place,layout.scale);
        tiles[i].image.close();
      }
      const actual = ctx.getImageData(0,0,w,h).data;
      cases.push({w,h,rows,cols,changed:actual.reduce((n,v,i)=>n+(v!==original[i]),0)});
    }
    return cases;
  });
  console.log(results);
  for (const row of results) assert.equal(row.changed,0);
  const composition = await page.evaluate(async () => {
    const w = 3501,h = 2701;
    const source = document.createElement('canvas');
    source.width=w; source.height=h;
    const ctx = source.getContext('2d');
    ctx.fillStyle='#2468ae';
    ctx.fillRect(0,0,w,h);
    const png = source.toDataURL();
    const node=document.createElement('div');
    node.className='react-flow__node selected';
    node.dataset.id='source';
    node.innerHTML='<div class="media-node__preview"><img></div>';
    document.body.append(node);
    const img = node.querySelector('img');
    img.src=png;
    await img.decode();
    const tool = window.__jsbSliceTool;
    const panel = tool.openPanel();
    panel.querySelector('[data-jsb-slice-ai]').click();
    panel.querySelector('[data-jsb-slice-overlap]').click();
    if (!panel.querySelector('.jsb-slice-panel__ai-hint').textContent.includes('32')) throw Error('Missing overlap hint');
    const rendered = await tool.renderSlices({src:png,title:'large.png'},2,2,undefined,true);
    const tiles = [], replies=new Map();
    for (const [i,file] of rendered.files.entries()) {
      const taskId = 'task'+i;
      tiles.push({taskId,sliceNodeId:'s'+i,rect:file.rect,row:file.rect.row,column:file.rect.column});
      const data = await new Promise(resolve=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(file.blob);
      });
      replies.set(taskId,{status:'completed',lastRunId:'r',lastDeliveryId:'d',
        images:[{assetId:'a'+i,mimeType:'image/png',base64:data}]});
    }
    const batch = window.__jsbSliceBatchPolicy.normalizeBatch({id:'b',projectId:'p',sourceNodeId:'source',
      sourceWidth:w,sourceHeight:h,rows:2,cols:2,tiles,padding:rendered.padding});
    const state = tool.createBatchState(batch);
    let saved, saves=0;
    window.chrome = window.chrome || {};
    window.chrome.runtime = {sendMessage:async message=>{
      if (message.type==='GET_SLICE_REFINEMENT_TILE') return {accepted:true,tile:replies.get(message.taskId)};
      if (message.type!=='COMPLETE_SLICE_REFINEMENT_BATCH') throw Error(message.type);
      saves++;
      saved=message;
      return {accepted:true};
    }};
    await tool.stitchBatch(state);
    if (!state.completed) throw Error(state.lastStatus);
    const out = new Image();
    out.src='data:image/png;base64,'+saved.imageBase64;
    await out.decode();
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(out,0,0);
    return [saves,saved.tileResults.length,out.naturalWidth,out.naturalHeight,...ctx.getImageData(1750,1350,1,1).data];
  });
  assert.deepEqual(composition,[1,4,3501,2701,36,104,174,255]);
  console.log('Large 2x2 batch, persisted geometry, PNG and single completion OK');

}

async function testMirror(page) {
  await page.route('**/*', route => route.fulfill({contentType:'text/html',body:`<!doctype html>
    <title>Gemini</title>
    <form role="search"><textarea id="prompt-textarea"></textarea><button type="submit">提交</button><input type="file"></form>
    <div hidden><textarea placeholder="发送"></textarea></div>
    <user-query>旧提问</user-query><model-response>旧回答</model-response>
    <form data-testid="composer">
      <div data-testid="composer-input"><textarea id="target" placeholder="输入问题"></textarea></div>
      <button type="submit" aria-label="停止生成">stop</button>
      <button type="button" aria-label="添加附件">+</button>
      <input id="files" hidden type="file" accept="image/*">
      <div role="button" data-testid="composer-submit-button" aria-label="发送" id="send">send</div>
      <span role="progressbar" hidden>upload</span>
    </form>`}));
  await page.goto('https://www.chatopens.net/app');
  await page.evaluate(() => {
    window.chrome = window.chrome || {};
    window.chrome.storage = { local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener(){}} };
    window.chrome.runtime = {onMessage:{addListener(){}},sendMessage:async()=>({})};
  });
  for (const name of JSON.parse(script('manifest.json')).content_scripts[0].js) {
    let content = script(name);
    if (name === 'contentScript.js') content = content.replace('  var contentScriptScope = globalThis;',`
      window.probe = {findComposer,findSendButton,findUploadInput,countComposerAttachments,composerIsUploading,
        userTurns,assistantTurns,submitTask,runResultPipeline,activeDeliveries,deliverCapturedResult,
        setReport: fn=>{report=fn}, override: rules=>{ADAPTER_RULES=mergeAdapterRules(rules)}};
      var contentScriptScope = globalThis;`);
    await page.addScriptTag({ content });
  }
  const selectors = await page.evaluate(() => {
    const p = window.probe;
    p.override({composer:['[bad='], sendButton:['broken[']});
    const region = document.querySelector('[data-testid="composer"]');
    const values = [p.findComposer()?.id,p.findSendButton()?.id,p.findUploadInput()?.id,
      p.userTurns().length,p.assistantTurns().length,p.countComposerAttachments(),p.composerIsUploading()];
    region.insertAdjacentHTML('beforeend','<div class="attachment-preview"><div class="image-preview"><button aria-label="Remove image">X</button></div></div>');
    region.querySelector('[role="progressbar"]').hidden=false;
    values.push(p.countComposerAttachments(),p.composerIsUploading());
    region.querySelector('.attachment-preview').remove();
    region.querySelector('[role="progressbar"]').hidden=true;
    document.querySelector('#send').remove();
    values.push(Boolean(p.findSendButton()));
    return values;
  });
  assert.deepEqual(selectors,['target','send','files',1,1,0,false,1,true,false]);
  const submitted = await page.evaluate(async () => {
    const p = window.probe;
    p.setReport(async () => ({accepted:true}));
    const form = document.querySelector('form[data-testid="composer"]');
    form.querySelector('button[type="submit"]').hidden = true;
    form.insertAdjacentHTML('beforeend','<button type="button" id="submit" data-testid="send-button">发送</button>');
    const input = form.querySelector('textarea'), files = [];
    let sends = 0;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 150;
    const png = canvas.toDataURL();
    input.addEventListener('paste',event=>{
      event.preventDefault();
      files.push(event.clipboardData.files[0].name);
      const bar = form.querySelector('[role="progressbar"]');
      bar.hidden = false;
      form.insertAdjacentHTML('beforeend','<div class="attachment-preview"><span class="image-preview">file</span></div>');
      setTimeout(()=>{bar.hidden = true;},70);
    });
    form.querySelector('#submit').onclick = () => {
      sends++;
      const user = document.createElement('user-query');
      user.textContent = input.value;
      const reply = document.createElement('model-response');
      reply.innerHTML = '<img alt="Generated image" width="150" height="150" src="'+png+'">';
      form.before(user,reply);
      input.value = '';
      form.querySelectorAll('.attachment-preview').forEach(el=>el.remove());
    };
    const data = {uiAdapterProfile:'geminiMirror',prompt:'生成图片 test',images:['a','b'].map(name=>({
      name:name+'.png',base64:png.split(',')[1],mimeType:'image/png'
    })),projectId:'p',taskId:'t',runId:'r',deliveryId:'d',expectedConversationUrl:location.href};
    const result = await p.submitTask(data);
    return [files,sends,result.rawResult.images.length,result.rawResult.images[0] === png];
  });
  assert.deepEqual(submitted,[['a-1.png','b-2.png'],1,1,true]);
  console.log('Offline Gemini mirror upload, submit and response capture OK');
  const delivery = await page.evaluate(async () => {
    const p = window.probe, ids = {projectId:'p',taskId:'t',runId:'r',deliveryId:'d'};
    let generations = 0, deliveries = 0;
    p.setReport(async message => {
      if (message.type === 'TASK_RESULT' && ++deliveries === 1) throw Error('missing ack');
    });
    const run = () => p.runResultPipeline(ids, async () => {
      generations++;
      return {rawResult:{images:[],responseText:'fixture'}};
    });
    await run();
    const state = p.activeDeliveries.get('p:t');
    await run();
    await p.deliverCapturedResult('p:t',state);
    return [generations,deliveries,p.activeDeliveries.size];
  });
  assert.deepEqual(delivery,[1,2,0]);
  console.log('Mirror selectors, attachment state and retry OK');
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  try {
    const page = await browser.newPage();
    page.on('pageerror',e=>console.error(e.message));
    await testCanvas(page);
    await testMirror(page);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
