// Offline UI exercise. Requires jsdom 26, no network access.
const {JSDOM}=require('jsdom'),fs=require('node:fs'),assert=require('node:assert/strict');
const dom=new JSDOM('<body></body>',{pretendToBeVisual:true,runScripts:'outside-only',url:'https://offline.invalid/'});
const w=dom.window,doc=w.document,baseline=process.env.HUAJING_BASE_DIR;
const items={},alerts=[];
let active=true;
w.requestAnimationFrame=fn=>setTimeout(()=>{if(active)fn()},8);
w.cancelAnimationFrame=clearTimeout;
w.chrome={storage:{local:{get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,items[k]])),set:async changes=>Object.assign(items,structuredClone(changes))}},downloads:{}};
w.alert=s=>alerts.push(s);w.confirm=()=>true;
w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
for(const file of ['imageControlPromptTags','promptLibraryGoalSearch','promptLibraryPractical','promptVariableModal','mediaTransfer','transferPanel','resultRecipes','canvasHooks']){
  if(baseline && ['mediaTransfer','transferPanel','resultRecipes'].includes(file))continue;
  let src=fs.readFileSync((baseline?baseline+'/':'')+'renderer/canvas/'+file+'.js','utf8');
  if(!baseline && file==='canvasHooks')src=src.replace('  function init() {','  globalThis.testing={promptBackupItem,validatePromptBackup,saveSuccessRecipe,loadPromptLibrary};\n  function init() {');
  w.eval(src);
}
const wait=n=>new Promise(r=>setTimeout(r,n));
(async()=>{
  w.__jsbOpenPromptLibraryPanel({});
  await wait(80);
  const query=doc.querySelector('input[type="search"]');
  const results=[];
  for(const row of fs.readFileSync('qa/search-cases.csv','utf8').trim().split(/\r?\n/).slice(1)){
    const [id,q,need]=row.split(',');
    query.value=q;
    query.oninput();
    await wait(210);
    const cards=[...doc.querySelectorAll('.jsb-pl-grid .jsb-pl-card')].slice(0,3);
    if(!cards.length && baseline){results.push([id,q,need,'','','','无结果','']);continue;}
    assert.ok(cards.length,q);
    const titles=cards.map(card=>card.querySelector('h4').textContent);
    [...cards[0].querySelectorAll('button')].find(b=>b.textContent==='详情').click();
    const text=doc.querySelector('.jsb-pl-detail__body pre')?.textContent || doc.querySelector('.jsb-pl-detail__body').textContent;
    assert.ok(text.length>0);
    const suggested=cards[0].textContent.includes('组合建议');
    while(titles.length<3) titles.push('');
    results.push([id,q,need,...titles,suggested?'组合':'词库',text.slice(0,230)]);
    doc.querySelector('.jsb-pl-detail__close').click();
  }
  const csv=[['编号','查询','必要条件','第一','第二','第三','首项类型','首项详情片段'],...results].map(row=>row.map(x=>'"'+String(x).replaceAll('"','""')+'"').join(',')).join('\n');
  if(process.argv[2])fs.writeFileSync(process.argv[2],'\ufeff'+csv);
  console.log('Observed',results.length,'queries · suggested first',results.filter(x=>x[6]==='组合').length);
  if(baseline)return;
  const card=doc.createElement('div');doc.body.append(card);
  const api=w.testing;
  w.__hjRecipes.attach(card,'test',{record:async()=>({record:{kind:'text_result',generationSnapshot:{prompt:'历史正文测试',mode:'text',slots:[{role:'角色'}]}}}),toast(){}},api.saveSuccessRecipe);
  card.querySelector('button').click();await wait(10);
  const d=doc.querySelector('dialog');assert.equal(d.querySelector('textarea').value,'历史正文测试');
  [...d.querySelectorAll('button')].at(-1).click();await wait(100);
  const saved=items.promptLibrary.items.at(-1);
  assert.equal(saved.content,'历史正文测试');
  const row=api.promptBackupItem(saved);
  for(const version of [1,2]){
    const data={format:'huajing-prompt-library',version,customItems:[],recipes:[version===1?{...row,history:undefined}:row],favorites:[saved.id]};
    const copy=api.validatePromptBackup(JSON.parse(JSON.stringify(data)));
    assert.equal(copy.items[0].content,saved.content);
    if(version===2)assert.equal(copy.items[0].history.roles[0],'角色');
  }
  assert.throws(()=>w.__hjRecipes.clean({roles:[],sample:'https://bad.invalid'}));
  assert.equal(alerts.length,0,alerts.join(','));
  const pick=doc.querySelector('#jsb-prompt-lib-panel input[type=file]');
  const restore=[...doc.querySelectorAll('#jsb-prompt-lib-panel button')].find(b=>b.textContent==='撤销导入');
  const existingCount=items.promptLibrary.items.length;
  async function importFile(choice){
    const data={format:'huajing-prompt-library',version:2,customItems:[],recipes:[{...row,content:'备份正文'}],favorites:[saved.id]};
    w.prompt=()=>choice;
    Object.defineProperty(pick,'files',{value:[new w.File([JSON.stringify(data)],'backup.json')],configurable:true});
    pick.onchange();
    for(let i=0;i<50&&!alerts.length;i++)await wait(20);
    assert.match(alerts.shift(),/^导入完成/);
  }
  for(const choice of ['1','2','3']){
    await importFile(choice);
    assert.equal(items.promptLibrary.items.length,existingCount+(choice==='2'?1:0));
    assert.equal(items.promptLibrary.items.find(i=>i.id===saved.id).content,choice==='3'?'备份正文':'历史正文测试');
    await restore.onclick();
    assert.equal(items.promptLibrary.items.length,existingCount);
    assert.equal(items.promptLibrary.items.at(-1).content,'历史正文测试');
  }
  console.log('Backup import: keep, clone, replace and rollback passed');
  console.log('Recipe UI, historic prompt, roles, v1/v2 parsing and thumbnail validation passed');
})().catch(e=>{console.error(e.stack,alerts);process.exitCode=1}).finally(()=>{active=false;w.close()});
