'use strict'

// Experimental building block. A caller must provide a durable, atomic store:
// claim(now), complete(job), requeue(job, {availableAt, reason}), checkpoint(job, value).
// This module does not start AI, touch user settings, or launch a process by itself.
class IdleScheduler {
  constructor({ store, run, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
    idleMs = 300000, retryMs = 60000, maxRetryMs = 3600000, onError = () => {} }) {
    if (!store || typeof run !== 'function') throw new TypeError('store and run are required')
    this.store = store; this.run = run; this.now = now; this.setTimer = setTimer; this.clearTimer = clearTimer
    this.idleMs = idleMs; this.retryMs = retryMs; this.maxRetryMs = maxRetryMs; this.onError = onError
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
    if (!job) { if (generation !== this.generation) this.arm(); return false }
    if (!this.eligible() || generation !== this.generation) {
      await this.store.requeue(job, { availableAt: this.now(), reason: 'interrupted' })
      this.arm(); return false
    }
    const controller = new AbortController()
    this.running = { job, controller }
    let nextDelay = null
    try {
      await this.run(job, { signal: controller.signal, checkpoint: value => this.store.checkpoint(job, value) })
      if (controller.signal.aborted) await this.store.requeue(job, { availableAt: this.now(), reason: 'interrupted' })
      else await this.store.complete(job)
    } catch (error) {
      const interrupted = controller.signal.aborted
      const attempt = Math.max(0, Number(job.attempts) || 0)
      const delay = interrupted ? 0 : Math.min(this.maxRetryMs, this.retryMs * 2 ** Math.min(attempt, 20))
      await this.store.requeue(job, { availableAt: this.now() + delay, reason: interrupted ? 'interrupted' : 'failed' })
      if (!interrupted) nextDelay = delay
    } finally {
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
