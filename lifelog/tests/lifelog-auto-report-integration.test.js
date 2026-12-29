'use strict'
const fs=require('fs'),os=require('os'),path=require('path'),http=require('http'),assert=require('assert'),Database=require('better-sqlite3')
const {ensureTables}=require('../../electron/lifelog-data-store'),{ManualActivityStore}=require('../manual/store')
const {AnalysisQueue}=require('../background/analysis-queue'),{due,fingerprint}=require('../background/report-schedule'),{processOne}=require('../background/worker')
;(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lifelog-auto-fixture-')),file=path.join(dir,'inventory.db'),db=new Database(file)
 let calls=0,offline=true,clock=new Date(2026,11,21,10).getTime()
 const server=http.createServer((req,res)=>{let body='';req.on('data',x=>body+=x);req.on('end',()=>{calls++;if(offline){res.writeHead(503);return res.end()}const reqBody=JSON.parse(body);const user=reqBody.messages.find(m=>m.role==='user')?.content||'';let tasks=[];try{tasks=JSON.parse(user.slice(user.indexOf('{'))).workEvidence.tasks}catch{};const text=JSON.stringify({headline:'讨论实验',workItems:tasks.slice(0,1).map(t=>({theme:t.theme,category:'沟通',content:'讨论方案',progressStatus:'inferred',taskIds:[t.id]}))});res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{role:'assistant',content:text}}]}))})})
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 try{
  ensureTables(db);const provider={id:'fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'mock',key:'fixture'}
  const schedule=Object.fromEntries(['day','week','month'].map(kind=>[kind,{enabled:true,time:'09:00'}]))
  fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({aiProviders:[provider],lifelogAutoReport:{schedule,providerId:provider.id,authorizationFingerprint:fingerprint(provider)}}))
  const manual=new ManualActivityStore(db,()=>clock)
  for(const d of [new Date(2026,11,20,12),new Date(2026,10,20,12)])manual.save({title:'线下讨论',start:d.getTime(),end:d.getTime()+3600000,category:'沟通',overlapPolicy:'exclude-manual'})
  const queue=new AnalysisQueue({getDb:()=>db,now:()=>clock}),events=due(clock,schedule)
  for(const event of events)queue.enqueue({kind:'report',dedupeKey:'report:'+event.key,payload:event})
  const execute=()=>processOne(db,dir,clock-300001,false,{now:()=>clock,status:async()=>({analyzing:true})})
  assert(await execute());assert.equal(calls,1);assert.equal(db.prepare("select attempts from lifelog_analysis_jobs where kind='report' order by id limit 1").get().attempts,1)
  offline=false;clock+=61000
  for(let i=0;i<3;i++){assert(await execute());if(i<2){assert.equal(await execute(),false,'successful reports must be spaced');clock+=300001}}
  assert.equal(db.prepare('select count(*) n from lifelog_drafts').get().n,3)
  assert.equal(db.prepare('select count(*) n from lifelog_auto_report_history').get().n,3)
  assert.equal(db.prepare("select count(*) n from lifelog_analysis_jobs where status='complete'").get().n,3)
  const previous=calls;assert.equal(await execute(),false);assert.equal(calls,previous)
  const {LifeLogSummaryService}=require('../../electron/lifelog-summary-service')
  const editor=new LifeLogSummaryService({getDb:()=>db,now:()=>clock}),existing=editor.listDrafts().drafts.find(x=>x.kind==='day')
  assert(existing);assert(editor.edit(existing.draftId,{summary:{headline:'人工修改保留'}}).ok)
  queue.enqueue({kind:'report',dedupeKey:'report:day:second-launch-test',payload:events[0]})
  clock+=300001
  assert(await execute());assert.equal(calls,previous,'existing period must not call model again')
  assert.equal(db.prepare('select count(*) n from lifelog_drafts').get().n,3)
  assert.equal(editor.getDraft(existing.draftId).draft.summary.headline,'人工修改保留')
  const draft=db.prepare('select data_json from lifelog_drafts limit 1').get();assert.equal(JSON.parse(draft.data_json).draft.confirmed,false)
  console.log('PASS automatic day/week/month Mock requests, offline retry, persistent drafts and duplicate suppression')
 }finally{server.closeAllConnections?.();server.close();db.close();fs.rmSync(dir,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1})
