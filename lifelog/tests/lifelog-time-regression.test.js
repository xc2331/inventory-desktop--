'use strict'
const assert = require('assert')
const { LifeLogAggregator } = require('../../electron/lifelog-aggregator')
const a = new LifeLogAggregator()
const t=100000
const raw={sessions:[{session_id:'s',started_at:t,ended_at:t+1000}],windows:[
 {id:1,session_id:'s',window_id:1,app:'A',state:'active',started_at:t,ended_at:t+800},
 {id:2,session_id:'s',window_id:2,app:'B',state:'active',started_at:t+100,ended_at:t+500}],
 stateEvents:[{ts:t,state_since:t,state:'active'},{ts:t+200,state_since:t+200,state:'idle'},
 {ts:t+400,state_since:t+400,state:'active'},{ts:t+500,state_since:t+500,state:'unknown'},
 {ts:t+600,state_since:t+600,state:'locked'},{ts:t+700,state_since:t+700,state:'active'}],
 contexts:[],fileEvents:[],sites:[],fileTotals:{},fileProjects:[],fileActions:[],fileConfidence:[]}
const report=a._compute(raw,t,t+1000,{kind:'custom',label:'test',range:{from:t,to:t+1000},warnings:[]},[])
assert.equal(report.totals.activeMs,400)
assert.equal(report.totals.idleMs,200)
assert.equal(report.totals.unknownWindowMs,100)
assert.equal(report.totals.afkMs,100)
assert.equal(report.totals.unobservedMs,200)
assert.equal(report.tasks.reduce((n,x)=>n+x.activeMs,0),report.totals.activeMs)
assert.equal(report.checks.identityOk,true)
assert.equal(report.checks.appSumMatchesActive,true)
assert.equal(report.checks.timelineSorted,true)
console.log('PASS state masks, overlapping windows, unknown, time identity, task totals')
