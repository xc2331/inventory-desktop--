'use strict'
const assert=require('node:assert/strict'),{applyManual}=require('../manual/aggregate')
const base={tasks:[{id:'task-1',segments:[{start:100,end:200}],activeMs:100}],timeline:[{start:100,end:200,kind:'active'}],totals:{activeMs:100,sessionMs:100}}
const row={id:'m1',title:'meeting',start_at:150,end_at:250,category:'沟通',project:'P',content:'discussion',notes:'',overlap_policy:'exclude-manual'}
let result=applyManual(base,[row],0,300)
assert.equal(result.totals.combinedActiveMs,150);assert.equal(result.totals.manualActiveMs,50);assert.equal(result.tasks[0].activeMs,100);assert.equal(result.tasks[1].activeMs,50)
result=applyManual(base,[{...row,overlap_policy:'exclude-computer'}],0,300)
assert.equal(result.totals.combinedActiveMs,150);assert.equal(result.totals.manualActiveMs,100);assert.equal(result.tasks[0].activeMs,50)
assert.equal(result.totals.activeMs,100);assert.equal(result.totals.sessionMs,100)
assert.equal(result.timeline.filter(x=>x.kind==='manual').length,1)
result=applyManual(base,[row,{...row,id:'m2',start_at:180,end_at:280}],0,300)
assert.equal(result.totals.combinedActiveMs,180);assert.equal(result.totals.manualActiveMs,80)
console.log('PASS manual and computer overlap allocation, manual overlap and original activity identity')

const minute=60000
const fixture={tasks:[{project:'A',segments:[{start:0,end:40*minute}]},{project:'B',segments:[{start:40*minute,end:97*minute}]},{project:'C',segments:[{start:97*minute,end:171*minute}]}],timeline:[],totals:{activeMs:171*minute}}
const day=applyManual(fixture,[{...row,project:'A',start_at:200*minute,end_at:291*minute}],0,300*minute)
assert.equal(day.totals.combinedActiveMs,262*minute)
assert.equal(day.timeline[0].spanMs,91*minute)
assert.deepEqual(day.projects.map(p=>p.activeMs/minute),[131,74,57])
assert(day.checks.projectSumMatchesActive)
const split=applyManual({...base,timeline:[{start:100,end:200,spanMs:100}]},[{...row,start_at:130,end_at:160,overlap_policy:'exclude-computer'}],0,300)
assert.deepEqual(split.timeline.map(b=>b.spanMs),[30,30,40])
const partial=applyManual(base,[row],0,300)
assert.equal(partial.manualActivities[0].actualMs,100)
assert.equal(partial.manualActivities[0].countedMs,50)
const shared=applyManual({...fixture,tasks:[...fixture.tasks,{project:'B',segments:[{start:0,end:50*minute}]}]},[],0,300*minute)
assert(shared.projectOverlap)
assert.equal(shared.projects.find(p=>p.project==='B').activeMs,97*minute)
assert.equal(shared.totals.combinedActiveMs,171*minute)
