const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../renderer/canvas/promptLibraryGoalSearch.js');
const search=global.__jsbPromptLibraryGoalSearch;
test('compound queries preserve product and constraints, re-index edits and rank over broad terms',()=>{
  const local={title:'摄影',group:'recipe',content:'耳机，白色背景，保留商标'};
  const broad={title:'白底图',group:'practical',content:'纯白背景'};
  const q='耳机 白底 保留logo';
  assert.equal(search.searchItems([broad,local],q,'')[0],local);
  assert.equal(search.matchesScenario(local,'background-scene'),true);
  local.content='室内光';
  assert.deepEqual(search.missing(local,q),['耳机','白底','保留logo']);
  assert.equal(search.searchItems([broad,local],q,'')[0],broad);
});
test('structured prompt respects subject colour and explicit exclusions',()=>{
  assert.doesNotMatch(search.compose('白色球鞋 灰色背景').content,/纯白背景/);
  assert.match(search.compose('儿童运动鞋 灰色背景').content,/灰色背景/);
  assert.match(search.compose('收音机 修复 不要上色').content,/不(要)?上色/);
  assert.equal(search.compose('无关搜索123'),null);
});
require('../renderer/canvas/promptVariableModal.js');
require('../renderer/canvas/mediaTransfer.js');
test('new and old variable syntaxes, optional slots, invalid image numbers and follow-up',()=>{
  const api=global.__jsbPromptVariables;
  const raw='【品名】{{品名}} {{颜色?}}';
  assert.deepEqual(api.extractVariables(raw),['品名','颜色?']);
  assert.equal(api.fillVariables(raw,{'品名':'茶'}),'茶茶 ');
  assert.throws(()=>global.__hjMedia.preflight(raw,2));
  assert.throws(()=>global.__hjMedia.preflight('图3做背景',2));
  assert.doesNotThrow(()=>global.__hjMedia.preflight('图3做背景',2,true));
});
