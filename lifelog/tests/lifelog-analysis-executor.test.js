'use strict'
const assert = require('assert')
const Database = require('better-sqlite3')
const { AnalysisExecutor } = require('../background/analysis-executor')

;(async()=>{
  let now=1000000, calls=0, abortSeen=false, resume
  const db=new Database(':memory:')
  const executor=new AnalysisExecutor({getDb:()=>db,now:()=>now,idleMs:300000,leaseMs:120000,
    setTimer:()=>1,clearTimer:()=>{},handlers:{fixture:async(payload,{signal,checkpoint,checkpointValue})=>{
      calls++; assert.equal(payload.value,'fixture')
      if(calls===1){await checkpoint({phase:1});await new Promise(r=>{resume=r;signal.addEventListener('abort',()=>{abortSeen=true;r()},{once:true})})}
      else assert.deepEqual(checkpointValue,{phase:1})
    }}})
  const first=executor.enqueue({kind:'fixture',dedupeKey:'fixture:1',payload:{value:'fixture'}})
  assert.equal(executor.enqueue({kind:'fixture',dedupeKey:'fixture:1'}).created,false)
  executor.setState('active',now);assert.equal(await executor.scheduler.pump(),false)
  executor.setState('idle',now);now+=300000
  const running=executor.scheduler.pump();await new Promise(r=>setImmediate(r))
  assert.equal(calls,1);executor.setState('active',now);assert.equal(abortSeen,true);await running
  assert.equal(db.prepare('SELECT status FROM lifelog_analysis_jobs WHERE id=?').get(first.id).status,'pending')
  executor.setState('idle',now);now+=300000;await executor.scheduler.pump()
  assert.equal(calls,2);assert.equal(db.prepare('SELECT status FROM lifelog_analysis_jobs WHERE id=?').get(first.id).status,'complete')
  executor.stop();db.close();console.log('PASS SQLite-backed idle executor interruption and checkpoint resume')
})().catch(e=>{console.error(e);process.exitCode=1})
