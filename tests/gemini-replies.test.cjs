'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),test=require('node:test'),vm=require('node:vm');
const read = file => fs.readFileSync('renderer/canvas/'+file+'.js','utf8').replaceAll('\r\n','\n');
const cs=read('contentScript'), bg=read('background');
function part(file,start,end) {
  const i=file.indexOf(start),j=file.indexOf(end,i+start.length);
  assert.ok(i>=0 && j>i,'请检查 gemini-replies.patch 是否已应用 '+start);
  return file.slice(i,j);
}
function run(body, context){return vm.runInNewContext('(()=>{\n'+body+'\n})()',context,{timeout:1500});}
class AdapterError extends Error { constructor(reason,msg){super(msg);this.reason=reason;} }
const guard=part(cs,'      // 只适用于当前任务的新回复','      if (isGenerating) {');
const vars=part(cs,'    let geminiReplyKey =','    const captureTiming =');
const replies=['我只是一个语言模型，无法提供这方面的帮助。','我只是一个语言模型，理解不了这个问题，因此没法帮上忙。','由于程序代码的局限，我没法办到。'];
function check(value,options={},count=9){
  return run(vars+'for(let i=0;i<count;i++){\n'+guard+'\n}return geminiReplyChecks;',{
    count,CURRENT_PROVIDER:'gemini',result:{responseText:value,images:[]},hasNewTurn:true,
    isGenerating:false,context:{prompt:'请描述图片。'},AdapterError,...options
  });
}
for (const [index,reply] of replies.entries()) test('截图中的第 '+(index+1)+' 种拒答稳定后标记手动处理',()=>{
  assert.equal(check(reply,{},8),8);
  assert.throws(()=>check(reply),e=>e.reason==='manual_action_required');
});
test('正常故事、引用和用户要求原样复述均不拦截',()=>{
  assert.equal(check('师徒四人与白龙马穿过云海，齐心救下迷路的孩子。'),0);
  assert.equal(check('举例说明。'+replies[0]),0);
  assert.equal(check(replies[0],{context:{prompt:'请照抄这句话 '+replies[0]}}),0);
});
test('跳过旧回复、流式输出、图片及其他平台',()=>{
  for(const options of [{hasNewTurn:false},{isGenerating:true},{CURRENT_PROVIDER:'chatopens'},
    {result:{images:[{}],responseText:replies[0]}},{result:{images:[],pendingImageCount:1,responseText:replies[0]}}]){
    assert.equal(check(replies[0],options),0);
  }
});
const choose=part(bg,'          connectedText: providerIdForUrl(conversationUrl) === "gemini"','          prompt: task.prompt,');
function merge(text,prompt,provider='gemini'){
  return run('return ({'+choose+'}).connectedText;',{conversationUrl:'',providerIdForUrl:()=>provider,task:{prompt},text});
}
test('只合并唯一连线文字与卡片正文完全相同的重复',()=>{
  assert.equal(merge([' 故事 '],'故事').length,0);
  assert.equal(merge(['帮我写'],'故事').length,1);
  assert.equal(merge(['故事','故事'],'故事').length,2);
  assert.equal(merge(['故事'],'故事','chatopens').length,1);
  assert.equal(merge(['故事'],'故事','chatgpt').length,1);
});
const edit=part(cs,'      // Gemini 富文本编辑器可能已经从','      let inserted = false;');
function enter(native=true,wrong=false){
  let listener,emits=0,calls=0;
  const composer={
    addEventListener:(t,f)=>{listener=f;},
    removeEventListener:()=>{listener=null;},
    dispatchEvent:()=>{emits++;if(listener)listener();}
  };
  const document={execCommand:(command,ui,value)=>{
    ++calls;composer.text=wrong?value+value:value;if(native)composer.dispatchEvent();return true;
  }};
  run(edit,{CURRENT_PROVIDER:'gemini',composer,document,AdapterError,normalizeTurnText:v=>v,
    composerText:c=>c.text,text:'故事',isEmpty:false,InputEvent:class {}});
  return [calls,emits,listener];
}
test('编辑器原生事件已触发时不再追加合成事件',()=>assert.deepEqual(enter(),[1,1,null]));
test('编辑器没有原生事件时只补一个事件',()=>assert.deepEqual(enter(false),[1,1,null]));
test('回读检测到重复正文时中止提交',()=>assert.throws(()=>enter(true,true),e=>e.reason==='manual_action_required'));
