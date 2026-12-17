const assert = require('node:assert/strict');
const test = require('node:test');
require('../renderer/canvas/policyUtils.js');
require('../renderer/canvas/slicePolicy.js');
require('../renderer/canvas/sliceBatchPolicy.js');
const policy = globalThis.__jsbSlicePolicy, store = globalThis.__jsbSliceBatchPolicy;

function fixture(w=701,h=503,rows=2,cols=3,scale=1) {
  const padding = policy.overlapPadding(w,h,rows,cols);
  const tiles = policy.buildSliceRects(w,h,rows,cols).map((rect,i)=>{
    const crop = policy.overlapCrop(rect,w,h,rows,cols,padding);
    return {rect,row:rect.row,column:rect.column,taskId:'task'+i,sliceNodeId:'node'+i,
      resultWidth:Math.round(crop.width*scale),resultHeight:Math.round(crop.height*scale)};
  });
  const batch = {sourceWidth:w,sourceHeight:h,rows,cols,padding,tiles,
    projectId:'p',sourceNodeId:'src',id:'b'};
  return {batch,tiles};
}
test('overlap metadata survives restore, legacy grids stay on the original path',()=>{
  const {batch}=fixture();
  const saved=store.upsertBatch({id:'p'},batch);
  assert.equal(store.listBatches(saved)[0].padding,batch.padding);
  delete batch.padding;
  assert.equal(Object.hasOwn(store.normalizeBatch(batch),'padding'),false);
  assert.throws(()=>store.normalizeBatch({...batch,padding:33}));
  assert.throws(()=>store.normalizeBatch({...batch,padding:-2}));
});
test('overlap is clamped for small cells, single images and huge images',()=>{
  assert.equal(policy.overlapPadding(400,400,1,1),0);
  assert.equal(policy.overlapPadding(10,20,2,2),0);
  assert.equal(policy.overlapPadding(9000,9000,4,4),32);
});
test('odd source, 2x output, shuffled responses and shared band coordinates',()=>{
  const {tiles,batch}=fixture(701,503,2,3,2);
  const result=policy.buildOverlapLayout([...tiles].reverse(),batch);
  assert.deepEqual([result.width,result.height],[1402,1006]);
  for (const [i,p] of result.tiles.entries()) {
    if(p.column) assert.equal(result.tiles[i-1].x+result.tiles[i-1].width,p.x+p.leftBand);
    if(p.row) assert.equal(result.tiles[i-3].y+result.tiles[i-3].height,p.y+p.topBand);
    assert.ok(p.x>=p.crop.x*2 && p.x+p.width<=(p.crop.x+p.crop.width)*2);
    assert.ok(p.y>=p.crop.y*2 && p.y+p.height<=(p.crop.y+p.crop.height)*2);
  }
});
test('outlier tiles, missing tiles, duplicates and mismatched dimensions cannot save silently',()=>{
  const {tiles,batch}=fixture();
  const layout = () => policy.buildOverlapLayout(tiles,batch);
  tiles[0].resultWidth+=3;
  assert.equal(layout().code,'minor_resize_confirmation_required');
  assert.ok(policy.buildOverlapLayout(tiles,batch,{allowMinorResize:true}).ok);
  tiles[0].resultWidth+=3;
  assert.equal(layout().code,'incompatible_scale');
  tiles[0]=tiles[1];
  assert.equal(layout().code,'invalid_source_grid');
  tiles.pop();
  assert.equal(layout().ok,false);
});
test('feathering blends in premultiplied alpha without dark borders',()=>{
  const pixels=(rgba)=>({width:1,height:1,data:new Uint8ClampedArray(rgba)});
  const current=pixels([0,0,255,255]);
  policy.blendOverlapStrip(pixels([255,0,0,0]),current,{leftBand:1,topBand:0,width:1,rightBand:0},0);
  assert.deepEqual([...current.data],[0,0,255,128]);
});
test('four solid tiles contribute equally at a symmetric intersection',()=>{
  const samples=[[255,0,0],[0,255,0],[0,0,255],[255,255,255]].map(rgb=>({
    width:1,height:1,data:new Uint8ClampedArray([...rgb,255])
  }));
  for (let i=1;i<4;i++) policy.blendOverlapStrip(samples[i-1],samples[i],
    {leftBand:i%2,topBand:i>1?1:0,width:1,rightBand:1-i%2},0);
  assert.deepEqual([...samples[3].data],[128,128,128,255]);
});
