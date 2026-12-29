'use strict'
const assert = require('assert')
const Database = require('better-sqlite3')
const { AnalysisQueue } = require('../background/analysis-queue')

let now = 10000
const db = new Database(':memory:')
const make = () => new AnalysisQueue({ getDb:()=>db, now:()=>now, leaseMs:5000 })
const a = make(), b = make()
const one = a.enqueue({kind:'visual',dedupeKey:'capture:1',payload:{cacheId:'fixture'}})
assert.equal(one.created, true)
assert.deepEqual(b.enqueue({kind:'visual',dedupeKey:'capture:1',payload:{cacheId:'other'}}), {id:one.id,created:false})
const first = a.claim(now)
assert.equal(first.id, one.id); assert.equal(b.claim(now), null)
assert.deepEqual(first.payload, {cacheId:'fixture'})
assert.equal(a.checkpoint(first, {step:1}), true)
now += 1000
assert.equal(a.renew(first, now), true)
now += 4001
assert.equal(b.claim(now), null)
now += 1000
const recovered = b.claim(now)
assert.equal(recovered.id, first.id); assert.notEqual(recovered.leaseToken, first.leaseToken)
assert.deepEqual(recovered.checkpoint, {step:1})
assert.equal(a.complete(first), false); assert.equal(a.checkpoint(first, {step:99}), false)
assert.equal(b.requeue(recovered, {availableAt:now+2000,reason:'failed'}), true)
assert.equal(a.claim(now), null); assert.equal(a.nextAvailableAt(), now+2000)
now += 2000
const retry = a.claim(now)
assert.equal(retry.attempts, 1); assert.equal(a.complete(retry), true)
assert.equal(b.complete(retry), false)
assert.equal(b.enqueue({kind:'visual',dedupeKey:'capture:1'}).created, true)
assert.throws(()=>a.enqueue({kind:'',dedupeKey:'x'}), /invalid/)
assert.throws(()=>a.enqueue({kind:'visual',dedupeKey:'big',payload:'x'.repeat(65537)}), /64 KiB/)
db.close()
console.log('PASS durable queue deduplication, lease recovery, stale owner, checkpoint, retry and limits')
