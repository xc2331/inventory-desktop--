'use strict'
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert'),{spawn}=require('child_process'),Database=require('better-sqlite3')
const {ensureTables}=require('../../../electron/lifelog-data-store'),{ManualActivityStore}=require('../../manual/store'),{VisionStore}=require('../../vision/store'),{AnalysisQueue}=require('../../background/analysis-queue'),{due,fingerprint}=require('../../background/report-schedule'),{requestControl,pipeNameForDataDir}=require('../../background/control-client')
;(async()=>{
 const dir=process.argv[2];if(!/^lifelog-auto-host-[a-f0-9-]{36}$/.test(path.basename(dir)))throw Error('isolated directory required')
 const db=new Database(path.join(dir,'inventory.db'));ensureTables(db);new VisionStore(()=>db).ensure();new AnalysisQueue({getDb:()=>db}).db()
 let calls=0,offline=true
 const server=http.createServer((req,res)=>{let body='';req.on('data',v=>body+=v);req.on('end',()=>{calls++;if(offline){res.writeHead(503);return res.end()}const message=JSON.parse(body).messages.find(m=>m.role==='user')?.content||'';let tasks=[];try{tasks=JSON.parse(message.slice(message.indexOf('{'))).workEvidence.tasks}catch{};res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{role:'assistant',content:JSON.stringify({headline:'测试讨论',workItems:tasks.slice(0,1).map(t=>({theme:t.theme,category:'沟通',taskIds:[t.id]}))})}}]}))})})
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const provider={id:'test',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'mock',key:'fixture'},auth=fingerprint(provider)
 const schedule=Object.fromEntries(['day','week','month'].map(k=>[k,{enabled:true,time:'00:00'}]))
 const config={browser:false,sensitive:[],blocked:[],interval:30,limit:30,retainHours:24,idleMs:180000,auth:'',autoReport:{schedule,auth}}
 fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({aiProviders:[provider],lifelogAutoReport:{schedule,providerId:'test',authorizationFingerprint:auth}}))
 fs.writeFileSync(path.join(dir,'lifelog-native.json'),JSON.stringify(config));fs.writeFileSync(path.join(dir,'lifelog-roots.txt'),'')
 const manual=new ManualActivityStore(db);for(const e of due(Date.now(),schedule))manual.save({title:'隔离线下讨论',start:e.anchor-3600000,end:e.anchor,category:'沟通',overlapPolicy:'exclude-manual'})
 const service=path.join(dir,'app','lifelog-service.exe'),ui=path.join(dir,'app','electron.exe')
 const child=spawn(service,[path.join(dir,'inventory.db'),ui,dir,'180'],{windowsHide:true,env:{...process.env,LIFELOG_TEST_IDLE:'1'},stdio:['ignore','ignore','pipe']});let error='';child.stderr.on('data',x=>error+=x)
 const control=command=>requestControl({pipeName:pipeNameForDataDir(dir),command,timeoutMs:800})
 const wait=ms=>new Promise(r=>setTimeout(r,ms)),deadline=Date.now()+90000
 try{
  let recovered=false
  while(Date.now()<deadline){
   await wait(500)
   if(child.exitCode!=null)throw Error(`host exited ${child.exitCode}: ${error}`)
   const row=db.prepare("SELECT count(*) n FROM lifelog_analysis_jobs WHERE kind='report' AND attempts>0").get()
   if(row.n&&!recovered){offline=false;recovered=true;db.prepare("UPDATE lifelog_analysis_jobs SET available_at=? WHERE kind='report' AND status='pending'").run(Date.now())}
   const done=db.prepare("SELECT count(*) n FROM lifelog_analysis_jobs WHERE kind='report' AND status='complete'").get().n
   if(recovered&&done>0&&done<3)db.prepare("UPDATE lifelog_analysis_jobs SET completed_at=? WHERE kind='report' AND status='complete'").run(Date.now()-300001)
   if(done===3)break
  }
  assert(recovered,'offline retry not exercised')
  assert.equal(db.prepare("SELECT count(*) n FROM lifelog_analysis_jobs WHERE kind='report' AND status='complete'").get().n,3)
  assert.equal(db.prepare('SELECT count(*) n FROM lifelog_drafts').get().n,3)
  const state=await control('status');assert(state.ok);const before=calls
  await control('reload-config');await wait(7000);assert.equal(calls,before,'reload must not repeat calls')
  assert.equal((await control('status')).analyzing,false,'analysis process must exit when queue is empty')
  console.log(JSON.stringify({result:'PASS',periods:3,drafts:3,calls,offlineRecovered:recovered,duplicateCalls:0,testOnlyIdleClock:true}))
 }finally{try{await control('shutdown')}catch{};await Promise.race([new Promise(r=>child.once('exit',r)),wait(2500)]);if(child.exitCode==null)child.kill();server.closeAllConnections?.();server.close();db.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
