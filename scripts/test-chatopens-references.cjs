// Offline ChatOpens mocks. All requests are intercepted before navigation.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const script = name => fs.readFileSync(path.resolve(__dirname,'../renderer/canvas',name),'utf8');
const prompt = 'Epic 3D environment concept art\nLow-angle courtyard, three references.';
const wrong = 'The previous unsent prompt';
async function fixture(page, mode) {
  await page.goto('https://www.chatopens.ai/');
  await page.evaluate(({mode,prompt,wrong}) => {
    document.title='ChatGPT';
    document.body.innerHTML=`<form data-type="unified-composer">
      <div id="tray"></div>
      <div id="prompt-textarea" class="ProseMirror" contenteditable="true"><p><br></p></div>
      <button type="button" id="composer-plus-btn" aria-label="添加文件">+</button>
      <button type="button" id="composer-submit-button" aria-label="发送提示">↑</button>
      <input type="file" id="upload-files" multiple hidden accept="image/*">
    </form>`;
    const tray=document.getElementById('tray'), editor=document.getElementById('prompt-textarea');
    if (mode==='same') editor.innerText=prompt;
    if (mode==='placeholder') editor.innerText='\u200b';
    if (mode==='outside-form') {
      const form=editor.closest('form');
      const host=document.createElement('div');
      host.dataset.testid='composer';
      form.before(host);
      host.append(tray,form);
    }
    if (mode==='upload-in-progress') tray.innerHTML='<span role="progressbar" aria-label="正在上传">45%</span>';
    if (mode==='different' || mode==='cancel') editor.innerText=wrong;
    if (mode==='old-file') tray.innerHTML='<div data-testid="composer-attachment">old file</div>';
    if (mode==='empty-shell') tray.innerHTML='<div class="composer-attachment-surface" role="button">+</div>';
    if (mode==='busy') tray.innerHTML='<div role="progressbar" aria-label="输入字数">0</div>';
    window.receipt={files:[],sends:[],progress:[],pastes:0,changes:0};
    window.chrome=window.chrome||{};
    window.chrome.storage={local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener(){}}};
    window.chrome.runtime={onMessage:{addListener(){}},sendMessage:async m=>{
      if (m.type==='HJ_TRANSFER_PROGRESS') receipt.progress.push([m.phase,m.count]);
      return {accepted:true};
    }};
    const add = file => {
      receipt.files.push(file.name);
      const item = document.createElement('div');
      item.className='composer-attachment-surface';
      item.setAttribute('role','button');
      item.innerHTML='<img alt="参考图" width="36" height="36"><button type="button" aria-label="移除图片">×</button><span role="progressbar" aria-label="正在上传">40%</span>';
      item.querySelector('img').src=URL.createObjectURL(file);
      tray.append(item);
      setTimeout(()=>item.querySelector('span').remove(),70);
      if (mode==='missing' && receipt.files.length===3) setTimeout(()=>item.remove(),300);
      if (mode==='edited' && receipt.files.length===1) editor.innerText='User typed during upload';
      if (mode==='remount') {
        const el=document.getElementById('prompt-textarea');
        el.replaceWith(el.cloneNode(true));
      }
    };
    document.querySelector('form').addEventListener('paste',event=>{
      receipt.pastes++;
      if (mode==='input-only') return;
      event.preventDefault();
      add(event.clipboardData.files[0]);
    });
    document.querySelector('input').onchange=event=>{
      receipt.changes++;
      for (const file of event.target.files) add(file);
    };
    document.querySelector('#composer-submit-button').onclick=()=>{
      const current=document.getElementById('prompt-textarea');
      const text=current.innerText;
      receipt.sends.push([text.replace(/\s+/g,' ').trim(),tray.querySelectorAll('img').length,tray.querySelectorAll('[aria-label="正在上传"]').length]);
      const turn=document.createElement('article');
      turn.dataset.turn='user';turn.innerText=text;
      document.body.prepend(turn);tray.replaceChildren();current.innerText='';
    };
  },{mode,prompt,wrong});
  for (const name of JSON.parse(script('manifest.json')).content_scripts[0].js) {
    let content=script(name);
    if(name==='contentScript.js') content=content.replace('  var contentScriptScope = globalThis;',`
      window.submitFixture=submitTask;
      waitForCompletion=async()=>({images:[]});
      var contentScriptScope = globalThis;`);
    await page.addScriptTag({content});
  }
  await page.evaluate(({prompt})=>{
    const c=document.createElement('canvas');
    const images=[1,2,3].map(i=>{
      c.width=50+i;
      return {name:'image-'+i+'.png',mimeType:'image/png',slotId:'s'+i,base64:c.toDataURL().split(',')[1]};
    });
    window.done=window.submitFixture({transfer:true,uiAdapterProfile:'chatopens',projectId:'p',taskId:'t',
      runId:'r',deliveryId:'d',expectedConversationUrl:location.href,prompt,images})
      .then(()=>null,e=>({error:e.message,reason:e.reason}));
  },{prompt});
  if (mode==='different'||mode==='cancel') {
    await page.locator(mode==='cancel'?'[data-hj-draft-cancel]':'[data-hj-draft-continue]').click({timeout:4000});
  }
  const actual=await page.evaluate(async()=>({error:await window.done,...receipt,
    original:document.querySelector('#prompt-textarea').innerText,
    saved:document.querySelector('[data-hj-saved-draft]')?.value}));
  console.log(mode,JSON.stringify(actual));
  if (mode==='missing' || mode==='edited') {
    assert.ok(actual.error);
    assert.equal(actual.sends.length,0);
    assert.equal(actual.changes,0);
    assert.equal(actual.files.length,mode==='missing'?3:1);
    return;
  }
  if (mode==='old-file'||mode==='cancel'||mode==='upload-in-progress') {
    assert.equal(actual.error?.reason,'manual_action_required');
    assert.equal(actual.files.length,0);
    assert.equal(actual.sends.length,0);
    if(mode==='cancel')assert.equal(actual.original,wrong);
    return;
  }
  assert.equal(actual.error,null);
  assert.deepEqual(actual.files,['image-1.png','image-2.png','image-3.png']);
  assert.deepEqual(actual.sends,[[prompt.replace(/\s+/g,' '),3,0]]);
  assert.ok(actual.progress.some(([phase,count])=>phase==='upload'&&count===3));
  if(mode==='different')assert.equal(actual.saved,wrong);
  if(mode==='input-only')assert.equal(actual.changes,1);
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  try {
    const page=await browser.newPage();
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
    for(const mode of process.argv.length>2 ? process.argv.slice(2) :
      ['same','clean','empty-shell','remount','input-only','different','cancel','old-file','busy','placeholder','outside-form','upload-in-progress','missing','edited']) await fixture(page,mode);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
