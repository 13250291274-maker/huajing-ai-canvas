// Run separately with fake-indexeddb. No real browser or network.
const assert=require('node:assert/strict');
global.indexedDB=require('fake-indexeddb').indexedDB;
global.createImageBitmap=async b=>({width:100,height:40,close(){}});
global.OffscreenCanvas=class {getContext(){return {drawImage(){}}} async convertToBlob(){return new Blob(['test']);}};
for (const name of ['mediaTransfer','resultDeliveryPolicy','resultSpool'])require('../renderer/canvas/'+name+'.js');
const spool=global.__hjSpool;
const meta={projectId:'p',taskId:'t',deliveryId:'d',runId:'r',total:3};
function part(index){return {...meta,source:String(index).repeat(64),index,
  image:{base64:Buffer.from([137,80,78,71,13,10,26,10,index]).toString('base64'),mimeType:'image/png'}};}
(async()=>{
  const live=()=>true;
  await assert.rejects(spool.put(part(0),()=>false));
  await assert.rejects(spool.put({...part(1),image:{base64:btoa('HTML'),mimeType:'image/png'}},live));
  const parts=await Promise.all([2,0].map(i=>spool.put(part(i),live)));
  assert.equal((await spool.list('p','t')).length,2);
  assert.equal(await spool.lookup(part(1)),null);
  assert.equal(await spool.lookup({...part(2),runId:'wrong'}),null);
  await assert.rejects(spool.put({...part(2),image:part(1).image},live));
  const images=[parts[1].part,(await spool.put(part(1),live)).part,parts[0].part];
  const files=(await spool.hydrate({...meta,images})).images;
  assert.equal(spool.blobFor({...files[0]}),undefined);
  assert.equal(files[0].base64,undefined);
  assert.deepEqual(await Promise.all(files.map(async x=>Buffer.from(await spool.blobFor(x).arrayBuffer()).toString('base64'))),[0,1,2].map(i=>part(i).image.base64));
  await assert.rejects(spool.hydrate({...meta,images:[...images].reverse()}));
  await spool.cleanup(r=>r.scope===spool.scopeKey(meta));
  assert.deepEqual(await spool.list('p','t'),[]);
  console.log('IndexedDB staging, out-of-order, missing-only retry, stale runs and cleanup passed · mocked decoder');
})().catch(e=>{console.error(e);process.exitCode=1});
