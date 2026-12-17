// Chromium exercises the shipped entry, IndexedDB, assistant, proof editor and export without contacting a provider.
const {chromium}=require("playwright");
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs");
const root=path.resolve(__dirname,"../renderer/canvas");
async function test(){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:920},serviceWorkers:"block"});
  const errors=[];
  page.on("pageerror",e=>{errors.push(e.message);console.log("page",e.message.slice(0,190))});
  page.on("console",m=>{if(m.type()==="error") console.log(m.text().slice(0,130))});
  await page.route("**/*",r=>{
    const u=new URL(r.request().url()),file=path.resolve(root,"."+u.pathname);
    if(u.hostname!=="canvas.test"||!file.startsWith(root+path.sep)||!fs.existsSync(file))return r.abort();
    return r.fulfill({path:file,...(/\.m?js$/.test(file)?{contentType:"text/javascript; charset=utf-8"}:{})});
  });
  await page.addInitScript(()=>{
    // The optional empty-canvas guide is delayed and unrelated to assistant readiness.
    localStorage.setItem("jsb-guide-dismissed", "1");
    window.calls=[]; window.exportsDone=[];
    const settings={local:{},session:{}};
    window.jsbDesktop={
      onRuntimeMessage(){},onStorageChanged(){},onPhotoshopImage(){},onPhotoshopStatus(){},photoshopStatus:async()=>({connected:false}),storageGet:async area=>settings[area],
      storageSet:async(area,patch)=>Object.assign(settings[area],patch),storageRemove:async()=>{},
      beginWorkbenchExport:async plan=>{window.exportsDone.push(plan);return {status:"started",jobId:"job-1"};},
      writeWorkbenchExportChunk:async(...args)=>({accepted:true,nextOffset:args[2]+args[3].length}),
      finishWorkbenchExportAsset:async()=>({accepted:true}),finishWorkbenchExport:async()=>({status:"completed"}),
      cancelWorkbenchExport:async()=>({status:"cancelled"}),
      async sendRuntimeMessage(request) {
        const lib=await import("/workbench/storage/workbenchDb.mjs");
        const database=window.wbdb ||=lib.createWorkbenchDb();
        const handlers={WORKBENCH_STUDIO_DB:lib.handleWorkbenchDbRpcRequest,WORKBENCH_DB_READ:lib.handleWorkbenchDbReadRequest,
          WORKBENCH_FAVORITE_BLOB_READ:lib.handleWorkbenchFavoriteBlobReadRequest,WORKBENCH_FAVORITE_BLOB_WRITE:lib.handleWorkbenchFavoriteBlobWriteRequest,
          WORKBENCH_ASSET_READ:lib.handleWorkbenchAssetReadRequest,WORKBENCH_TASK_RUN_QUERY:lib.handleWorkbenchTaskRunQuery};
        if (handlers[request.type])return handlers[request.type]({isTrustedSender:()=>true,getWorkbenchDb:()=>database,request,
          queryTaskRun:async()=>({status:"queued"}),readAsset:async()=>window.imageBlob});
        if(request.type==="WORKBENCH_CREATE_BATCH_PROJECT"){
          const p=request.payload;
          window.mockProject={id:p.projectId,graph:{nodes:[],edges:[]}};
          await database.prepareBatch({batch:{batchId:p.batchId,projectId:p.projectId,status:"creating",createdAt:1,updatedAt:1},
            items:p.items.map(i=>({...i,batchId:p.batchId,projectId:p.projectId,status:"creating"})),
            command:{commandId:request.commandId,batchId:p.batchId,stage:"prepared",planHash:request.planHash,payload:p}});
          return {accepted:true};
        }
        if(request.type==="RUN_TASK"){
          window.calls.push(request);
          window.mockProject.graph.nodes.push({kind:"result",id:"result-"+request.taskId,assetId:"asset-"+window.calls.length,taskId:request.taskId,runId:request.runId});
          return {accepted:true};
        }
        return {accepted:true,result:[],snapshot:{waiting:[],running:[]}};
      }
    };
  });
  page.setDefaultTimeout(7000);
  const click=name=>page.getByRole("button",{name,exact:true}).first().click();
  try {
    await page.goto("https://canvas.test/index.html");
    await page.waitForFunction(()=>window.__jsbCanvasWorkbenchUI && window.__jsbCanvasWorkbenchBridge);
    await page.evaluate(async()=>{
      const bridge=window.__jsbCanvasWorkbenchBridge;
      window.__jsbCanvasWorkbenchBridge={...bridge,queryProject:async id=>id&&id===window.mockProject?.id?window.mockProject:bridge.queryProject(id)};
      window.imageBlob=await (await fetch("/brand-logo.png")).blob();
    });
    // The first pointerdown can otherwise rearrange the toolbar before pointerup.
    await page.evaluate(async () => {
      await window.__jsbLazy.ensureAll();
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await page.locator("#huajing-assistant-open").click();
    await click("试用示例");
    await page.locator(".ha-studio input[type=file]").first().setInputFiles(path.join(root,"brand-logo.png"));
    await page.waitForSelector(".ha-source img");
    await click("本地拆解");
    assert.equal(await page.locator(".ha-shot").count(),8);
    if(process.env.HJ_SCREEN)await page.screenshot({path:process.env.HJ_SCREEN});
    await click("核对并生成");await click("返回修改");
    assert.equal(await page.evaluate(()=>calls.length),0);
    await click("核对并生成");await click("确认生成 · 8 次");
    await page.waitForFunction(()=>calls.length===8);
    await click("刷新");await page.waitForSelector(".ha-thumb");
    await click("对比与排版");
    await page.locator(".ha-proof canvas").click();
    await page.locator(".ha-proof input[type=text]").fill("商品标题");
    await click("合成并导出");
    await page.waitForFunction(()=>exportsDone.length>0);
    await page.waitForFunction(()=>document.querySelector(".ha-proof .ha-note:last-child")?.textContent.includes("已导出"));
    await click("关闭");
    assert.equal(await page.evaluate(()=>exportsDone[0].items.length),1);
    await page.setViewportSize({width:1024,height:768});
    assert.ok(await page.evaluate(()=>document.querySelector(".ha-studio").scrollWidth<=document.querySelector(".ha-studio").clientWidth+2));
    await click("工作流");await click("AI 创作助手");
    assert.equal(await page.locator(".ha-shot").count(),8);
    if (process.env.HJ_STRESS) {
      const results=await page.evaluate(async()=>{
        window.__jsbCanvasWorkbenchUI.close();
        const bridge=window.__jsbCanvasWorkbenchBridge;
        const project=await bridge.queryProject();
        const canvas=new OffscreenCanvas(3840,2160);
        const ctx=canvas.getContext("2d");
        const records=[];
        for(let i=0;i<100;i++){
          const g=ctx.createLinearGradient(0,0,3840,2160);
          g.addColorStop(0,"hsl("+(i*3)+",64%,58%)");
          g.addColorStop(1,"#111928");
          ctx.fillStyle=g;
          ctx.fillRect(0,0,3840,2160);
          const data=await canvas.convertToBlob({type:"image/jpeg",quality:0.86});
          records.push({id:"asset-"+crypto.randomUUID(),blob:data,createdAt:Date.now()});
        }
        const p={...project,id:"project-"+crypto.randomUUID(),name:"压力测试",updatedAt:Date.now(),
          graph:{nodes:Array.from({length:500},(_,i)=>({id:"node-"+crypto.randomUUID(),kind:"image",
            title:"4K-"+i,assetId:records[i%100].id,position:{x:70+320*(i%25),y:60+260*Math.floor(i/25)}})),edges:[]}};
        await new Promise((resolve,reject)=>{
          const req=indexedDB.open("gpt-node-canvas");
          req.onerror=()=>reject(req.error);
          req.onsuccess=()=>{
            const db=req.result;
            const tx=db.transaction(["projects","assets"],"readwrite");
            tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);
            tx.objectStore("projects").add(p);
            for(const rec of records)tx.objectStore("assets").add(rec);
          };
        });
        const start=performance.now();
        await bridge.openProject(p.id);
        return [(await bridge.queryProject()).graph.nodes.length,Math.round(performance.now()-start)];
      });
      assert.equal(results[0],500);
      await page.waitForFunction(()=>[...document.querySelectorAll(".media-node__preview img")].some(img=>img.srcset && img.complete),null,{timeout:20000});
      const mounted=await page.locator(".media-node__preview img").count();
      assert.ok(mounted>0 && mounted<500,"off-screen nodes must be culled");
      const picture=page.locator('.media-node__preview img[srcset]').first();
      const box=await picture.boundingBox();
      await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
      await page.keyboard.press("Space");
      await page.waitForFunction(()=>document.querySelector(".hj-original-preview img")?.naturalWidth===3840);
      await page.keyboard.press("Escape");
      console.log("PASS 500 image nodes, 100 distinct UHD gradient JPEG assets, project switch",results[1],"ms, mounted",mounted,"nodes, Space opens original at 3840px");
    }
    assert.deepEqual(errors,[]);
    console.log("PASS",browser.version(),"assistant 8 shots, confirmation, IndexedDB roundtrip, proof and export");
  }catch(e) {
    console.error((await page.locator("body").innerText()).slice(-630));if(process.env.HJ_SCREEN)await page.screenshot({path:process.env.HJ_SCREEN+".err.png"});throw e;
  }finally {await browser.close();}
}
test().catch(e=>{console.error(e);process.exitCode=1;});
