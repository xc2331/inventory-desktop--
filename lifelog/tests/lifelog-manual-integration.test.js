'use strict'
const assert=require('assert'),Database=require('better-sqlite3')
const {ensureTables}=require('../../electron/lifelog-data-store')
const {LifeLogAggregator}=require('../../electron/lifelog-aggregator')
const {ManualActivityStore}=require('../manual/store')
const db=new Database(':memory:');ensureTables(db)
const anchor=new Date(2026,11,23,15).getTime(),store=new ManualActivityStore(db,()=>anchor)
store.save({title:'线下讨论',start:anchor-3600000,end:anchor-1800000,category:'沟通',project:'研究项目',content:'讨论实验方案',overlapPolicy:'exclude-manual'})
const aggregator=new LifeLogAggregator({getDb:()=>db,now:()=>anchor,logger:{warn(){},error(){}}})
for(const report of [aggregator.daily(anchor),aggregator.weekly(anchor),aggregator.monthly(anchor)]){
 assert.equal(report.totals.manualActiveMs,1800000);assert.equal(report.totals.combinedActiveMs,1800000)
 assert(report.tasks.some(t=>t.source==='manual'&&t.theme==='线下讨论'&&t.category==='沟通'))
 assert(report.projects.some(p=>p.project==='研究项目'&&p.activeMs===1800000))
 assert(report.timeline.some(t=>t.kind==='manual'));assert(report.checks.identityOk)
 if(report.byDay)assert(report.byDay.some(x=>x.activeMs===1800000))
}
const {generateActivitySummary}=require('../../electron/lifelog-ai-summary')
;(async()=>{let calls=0;const response=await generateActivitySummary({report:aggregator.daily(anchor),options:{includeWorkEvidence:true,retries:0},chat:async()=>{calls++;return {ok:true,text:JSON.stringify({headline:'讨论实验',workItems:[{theme:'线下讨论',category:'沟通',taskIds:[aggregator.daily(anchor).tasks[0].id]}]})}}});assert(response.ok,response.error);assert.equal(calls,1);db.close();console.log('PASS manual-only daily, weekly, monthly aggregation, timeline and summary')})().catch(e=>{db.close();console.error(e);process.exitCode=1})
