// Real page adapter functions in a synthetic DOM. No external navigation or account operations.
const {JSDOM}=require('jsdom'), assert=require('node:assert/strict'),fs=require('node:fs');
const root='renderer/canvas/';
const baseline=process.env.HUAJING_BASE_DIR;
const read=name=>fs.readFileSync((baseline?baseline+'/':'')+root+name+'.js','utf8');
const routes=[];
for(const domain of ['com','ai','net','vip'])for(const profile of ['chatopens','chatopensWork','geminiMirror'])
  routes.push([profile,'www.chatopens.'+domain]);
routes.push(['chatgpt','chatgpt.com'],['gemini','gemini.google.com']);
async function run(profile,host) {
  const mirror=profile==='geminiMirror',gemini=profile==='gemini';
  const dom=new JSDOM('<html><head><title>'+(gemini||mirror?'Gemini':'ChatGPT')+'</title><style>*{opacity:1}</style></head><body><form data-testid="composer"><rich-textarea><div id="prompt-textarea" role="textbox" contenteditable="true"></div></rich-textarea><button type="button" aria-label="Send message">Send</button></form></body></html>',
    {url:'https://'+host+(gemini||mirror?'/app/session':'/c/session'),runScripts:'outside-only'});
  const w=dom.window,d=w.document;
  const counts=[],log=[],newFiles=[],stored=new Map(),reads=[],clocks=[];
  let skip=false,fail=true;
  try {
    w.HTMLElement.prototype.getBoundingClientRect=()=>({left:0,right:50,top:0,bottom:20,width:50,height:20});
    w.TextEncoder=TextEncoder;
    Object.defineProperty(w,'crypto',{value:crypto});
    w.DataTransfer=class{constructor(){this.files=[];this.items={add:file=>this.files.push(file)};}};
    w.chrome={runtime:{onMessage:{addListener(){}},sendMessage:async m=>{
      if (m.type!=='HJ_STAGE')return;
      if(m.image)stored.set(m.index,{index:m.index,source:m.source,staged:true});
      return {part:stored.get(m.index)};
    }},storage:{onChanged:{addListener(){}},local:{get:async()=>({}),set:async()=>{}}}};
    for(const name of ['aiProviderPolicy','policyUtils','featuresPolicy','chatopensAdapterPolicy','uploadDedupePolicy','runGatePolicy','resultDeliveryPolicy'])w.eval(read(name));
    let script=read('contentScript');
    script=script.slice(0,script.indexOf('  try { installDiagOverlay();'))+
      'imageUrlToBase64=window.readImage;globalThis.api={uploadImages,serializeTaskResult,createUploadDeliveryLedger,countComposerAttachments,findComposer,provider:CURRENT_PROVIDER};})();';
    w.readImage=async url=>{
      const index=Number(url.split('/').at(-1));reads.push(index);
      if(index===1&&fail)throw Error('fixture failure');
      return {base64:btoa('bytes'+index),mimeType:'image/png'};
    };
    w.eval(script);
    const {api}=w;
    if(!api)throw Error('Adapter did not load');
    assert.equal(api.provider,gemini?'gemini':profile==='chatgpt'?'chatgpt':'chatopens');
    const area=d.querySelector('form'),editor=api.findComposer();
    editor.addEventListener('paste',e=>{
      const file=e.clipboardData.files[0];log.push(file.name);
      if(skip && log.length===5)return;
      const card=d.createElement('div');
      card.innerHTML=gemini?'<file-chip><file-preview></file-preview></file-chip>':mirror?'<div class="attachment-preview"></div>':
        profile==='chatopensWork'?'<button aria-label="Remove attachment"></button>':'<div data-testid="composer-attachment"><div class="file-preview"></div></div>';
      area.append(card);newFiles.push(card);
    });
    const upload=async n=>{
      log.length=0;newFiles.splice(0).forEach(el=>el.remove());
      const images=Array.from({length:n},(_,i)=>({name:'same.png',slotId:'s'+i,base64:btoa('pixels'+String(i).padStart(2,'0')),mimeType:'image/png'}));
      const ledger=api.createUploadDeliveryLedger(images);ledger.strict=true;
      const start=performance.now();
      await api.uploadImages(undefined,images,ledger,profile);
      await api.uploadImages(undefined,images,ledger,profile);
      counts.push(api.countComposerAttachments());
      if(!baseline)assert.equal(api.countComposerAttachments(),n);
      assert.equal(log.length,n);
      if(n>1)assert.deepEqual(log,images.map((_,i)=>'same-'+(i+1)+'.png'));
      clocks.push(Math.round(performance.now()-start));
    };
    for(const n of [1,5,10])await upload(n);
    if (baseline)return [profile,host,...clocks,counts.join('/'),'未测','未测','未测'];
    const realNow=w.Date.now;
    let t=realNow();w.Date.now=()=>t+=22000;
    skip=true;
    await assert.rejects(upload(5),e=>e.reason==='manual_action_required');
    w.Date.now=realNow;
    assert.equal(log.length,5);assert.equal(api.countComposerAttachments(),4);
    const cache=new Map();cache.transferRun='run';
    const result={images:[0,1,2].map(i=>'https://'+host+'/image/'+i),responseText:''};
    const deposit=()=>api.serializeTaskResult(result,'p','t',true,cache,'d');
    await assert.rejects(deposit());
    assert.equal(stored.size,2);
    fail=false;
    const response=await deposit();
    assert.deepEqual(Array.from(response.images,x=>x.index),[0,1,2]);
    assert.deepEqual(reads.slice().sort(),[0,1,1,2]);
    return [profile,host,...clocks,counts.join('/'),'已阻止','仅补第2张','未测'];
  }finally{w.close();}
}
(async()=>{
  const rows=[];
  for(let i=0;i<routes.length;i+=3)rows.push(...await Promise.all(routes.slice(i,i+3).map(args=>run(...args))));
  const csv=[['模式','模拟域名','1图粘贴ms','5图粘贴ms','10图粘贴ms','检测1/5/10附件数','缺最后1图','三图第二张失败后','实网'],...rows].map(r=>r.join(',')).join('\n');
  console.log(csv);
  if(process.argv[2])fs.writeFileSync(process.argv[2],'\ufeff'+csv+'\n');
})().catch(e=>{console.error(e);process.exitCode=1;});
