'use strict'

// A caller provides a durable, atomic store and an abort-aware worker.
// This module does not start AI, touch user settings, or launch a process by itself.
class IdleScheduler {
  constructor({ store, run, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
    idleMs = 300000, retryMs = 60000, maxRetryMs = 3600000, leaseRenewMs = 30000, onError = () => {} }) {
    if (!store || typeof run !== 'function') throw new TypeError('store and run are required')
    this.store = store; this.run = run; this.now = now; this.setTimer = setTimer; this.clearTimer = clearTimer
    this.idleMs = idleMs; this.retryMs = retryMs; this.maxRetryMs = maxRetryMs
    this.leaseRenewMs = Math.max(1, Math.min(leaseRenewMs, Number.isFinite(store.leaseMs) ? Math.floor(store.leaseMs / 3) : leaseRenewMs))
    this.onError = onError
    this.state = 'unknown'; this.since = null; this.generation = 0
    this.timer = null; this.running = null; this.claiming = false; this.stopped = false
  }
  eligible() { return !this.stopped && this.state === 'idle' && Number.isFinite(this.since) && this.now() - this.since >= this.idleMs }
  setState(state, since = this.now()) {
    const changed = this.state !== state || this.since !== since
    this.state = state; this.since = since
    if (changed) this.generation++
    if (this.timer) { this.clearTimer(this.timer); this.timer = null }
    if (changed && this.running) this.running.controller.abort()
    this.arm()
  }
  notifyWork() { this.arm() }
  arm(delay) {
    if (this.singleShot) return
    if (this.stopped || this.state !== 'idle' || !Number.isFinite(this.since) || this.running || this.claiming || this.timer) return
    const wait = Math.max(0, Number.isFinite(delay) ? delay : this.since + this.idleMs - this.now())
    this.timer = this.setTimer(() => { this.timer = null; this.pump().catch(this.onError) }, wait)
    this.timer?.unref?.()
  }
  async pump() {
    if (!this.eligible() || this.running || this.claiming) return false
    const generation = this.generation
    this.claiming = true
    let job
    try { job = await this.store.claim(this.now()) } catch (error) {
      this.claiming = false
      this.arm(this.retryMs)
      throw error
    } finally { this.claiming = false }
    if (!job) {
      if (generation !== this.generation) this.arm()
      else if (typeof this.store.nextAvailableAt === 'function') {
        try {
          const next = await this.store.nextAvailableAt()
          if (Number.isFinite(next)) this.arm(Math.max(1, next - this.now()))
        } catch (error) { this.onError(error); this.arm(this.retryMs) }
      }
      return false
    }
    if (!this.eligible() || generation !== this.generation) {
      await this.store.requeue(job, { availableAt: this.now(), reason: 'interrupted' })
      this.arm(); return false
    }
    const controller = new AbortController()
    const current = { job, controller, leaseTimer: null }
    this.running = current
    const renew = () => {
      // Keep the lease until the worker actually settles, even after abort:
      // an uncooperative request must not overlap a reclaimed copy of the job.
      if (typeof this.store.renew !== 'function' || this.running !== current) return
      current.leaseTimer = this.setTimer(async () => {
        current.leaseTimer = null
        if (this.running !== current) return
        try {
          if (!(await this.store.renew(job, this.now()))) { controller.abort(); return }
          renew()
        } catch (error) { controller.abort(); this.onError(error) }
      }, this.leaseRenewMs)
      current.leaseTimer?.unref?.()
    }
    renew()
    let nextDelay = null
    try {
      await this.run(job, { signal: controller.signal, checkpoint: async value => {
        if (controller.signal.aborted || await this.store.checkpoint(job, value) === false) {
          controller.abort(); throw new Error('analysis job lease lost')
        }
      } })
      if (controller.signal.aborted) await this.store.requeue(job, { availableAt: this.now(), reason: 'interrupted' })
      else if (await this.store.complete(job) === false) throw new Error('analysis job lease lost')
    } catch (error) {
      const interrupted = controller.signal.aborted
      const attempt = Math.max(0, Number(job.attempts) || 0)
      const delay = interrupted ? 0 : Math.min(this.maxRetryMs, this.retryMs * 2 ** Math.min(attempt, 20))
      const reason=error?.code==='LIFELOG_AUTH'?'failed:authorization':error?.code==='LIFELOG_MODEL'?'failed:service':'failed'
      await this.store.requeue(job, { availableAt: this.now() + delay, reason: interrupted ? 'interrupted' : reason })
      if (!interrupted) nextDelay = delay
    } finally {
      if (current.leaseTimer) this.clearTimer(current.leaseTimer)
      this.running = null
      this.arm(nextDelay)
    }
    return true
  }
  stop() {
    this.stopped = true; this.generation++
    if (this.timer) { this.clearTimer(this.timer); this.timer = null }
    this.running?.controller.abort()
  }
}
module.exports = { IdleScheduler }
