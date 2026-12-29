'use strict'
const assert=require('node:assert/strict'),{due,normalize}=require('../background/report-schedule')
const all={day:{enabled:true,time:'09:00'},week:{enabled:true,time:'09:00'},month:{enabled:true,time:'09:00'}}
let result=due(new Date(2027,0,4,10).getTime(),all)
assert.deepEqual(result.map(x=>x.key),['day:2027-1-3','week:2027-1-4','month:2026-12'])
result=due(new Date(2027,0,4,8).getTime(),all)
assert.equal(result[0].key,'day:2027-1-2');assert.equal(result[1].key,'week:2026-12-28')
assert.equal(normalize({day:{enabled:true,time:'bad'}}).day.time,'09:00')
assert.deepEqual(due(Date.now(),{}),[])
console.log('PASS daily, weekly, monthly local schedule and missed-run boundaries')
