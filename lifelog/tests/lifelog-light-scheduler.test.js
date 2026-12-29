'use strict'
const assert = require('assert')
const { IdleScheduler } = require('../background/idle-scheduler')

async function run() {
  let now = 1000000, nextTimer = 0
  const timers = new Map(), jobs = [{ id: 1 }], completed = [], requeued = [], checkpoints = []
  const store = {
    claim: async () => jobs.shift() || null,
    complete: async job => completed.push(job.id),
    requeue: async (job, info) => { requeued.push(info); jobs.push(job) },
    checkpoint: async (job, value) => checkpoints.push([job.id, value])
  }
  let started = 0, sawAbort = false, resolveJob
  const s = new IdleScheduler({ store, now: () => now,
    setTimer: (fn, ms) => { const id = ++nextTimer; timers.set(id, { fn, ms }); return id },
    clearTimer: id => timers.delete(id),
    run: async (_job, { signal, checkpoint }) => { started++; await checkpoint('step-1'); await new Promise(resolve => {
      resolveJob = resolve; signal.addEventListener('abort', () => { sawAbort = true; resolve() }, { once:true })
    }) }
  })
  s.setState('active', now); assert.equal(await s.pump(), false); assert.equal(started, 0)
  s.setState('idle', now); now += 299999; assert.equal(await s.pump(), false)
  now++; const first = s.pump(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(started, 1); assert.deepEqual(checkpoints, [[1, 'step-1']])
  s.setState('active', now); assert.equal(sawAbort, true); await first
  assert.equal(requeued[0].reason, 'interrupted'); assert.deepEqual(completed, [])
  s.setState('idle', now); now += 300000; const second = s.pump(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(started, 2); resolveJob(); await second; assert.deepEqual(completed, [1])
  s.stop(); assert.equal(await s.pump(), false)

  let released, resolveClaim
  const race = new IdleScheduler({ now: () => now, idleMs:0, setTimer:() => 1, clearTimer:() => {},
    store: { claim:() => new Promise(r => { resolveClaim = r }), requeue:async (_j, x) => { released = x }, complete:async()=>{}, checkpoint:async()=>{} },
    run:async()=>{ throw Error('must not start') }
  })
  race.setState('idle', now); const pending = race.pump(); race.setState('active', now); resolveClaim({ id:2 }); await pending
  assert.equal(released.reason, 'interrupted'); race.stop()
  let failed, scheduled
  const failure = new IdleScheduler({ now:() => now, idleMs:0, retryMs:1000,
    setTimer:(_fn, ms) => { scheduled = ms; return 1 }, clearTimer:()=>{},
    store:{ claim:async()=>({id:3,attempts:1}), requeue:async (_j, info)=>{ failed=info }, complete:async()=>{}, checkpoint:async()=>{} },
    run:async()=>{ throw Error('temporary failure') }
  })
  failure.setState('idle', now); failure.timer = null; await failure.pump()
  assert.equal(failed.reason, 'failed'); assert.equal(failed.availableAt, now + 2000); assert.equal(scheduled, 2000); failure.stop()
  const unavailable = new IdleScheduler({ now:()=>now, idleMs:0, retryMs:1500,
    setTimer:(_fn, ms)=>{ scheduled=ms; return 1 }, clearTimer:()=>{},
    store:{claim:async()=>{throw Error('storage unavailable')}}, run:async()=>{} })
  unavailable.setState('idle', now); unavailable.timer = null
  await assert.rejects(() => unavailable.pump(), /storage unavailable/); assert.equal(scheduled, 1500); unavailable.stop()
  let renewCallback, renewals=0, settle
  const hold = new IdleScheduler({now:()=>now,idleMs:0,leaseRenewMs:1000,
    setTimer:(fn,ms)=>{if(ms===1000)renewCallback=fn;return 1},clearTimer:()=>{},
    store:{claim:async()=>({id:4}),renew:async()=>{renewals++;return true},requeue:async()=>true,complete:async()=>true,checkpoint:async()=>true},
    run:async()=>new Promise(r=>{settle=r})})
  hold.setState('idle',now);hold.timer=null;const held=hold.pump();await new Promise(r=>setImmediate(r))
  hold.setState('active',now);await renewCallback();assert.equal(renewals,1)
  settle();await held;hold.stop()
  console.log('PASS idle threshold, checkpoint, cancellation, requeue, backoff and claim race')
}
run().catch(e => { console.error(e); process.exitCode = 1 })
