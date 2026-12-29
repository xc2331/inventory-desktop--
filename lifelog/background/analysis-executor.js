'use strict'

const { AnalysisQueue } = require('./analysis-queue')
const { IdleScheduler } = require('./idle-scheduler')

/**
 * Process-local analysis executor. The host supplies explicitly authorized
 * handlers and activity changes. It does not create timers or call a model until
 * a host sets idle state and enqueues work.
 */
class AnalysisExecutor {
  constructor({getDb, handlers = {}, now = Date.now, idleMs = 300000, leaseMs = 120000,
    retryMs = 60000, onError = () => {}, setTimer, clearTimer, reportKinds = null} = {}) {
    this.handlers = handlers
    this.queue = new AnalysisQueue({getDb,now,leaseMs,reportKinds})
    this.scheduler = new IdleScheduler({store:this.queue,now,idleMs,retryMs,onError,
      ...(setTimer ? {setTimer} : {}), ...(clearTimer ? {clearTimer} : {}),
      run: async (job, context) => {
        const handler = this.handlers[job.kind]
        if (typeof handler !== 'function') throw new Error(`unsupported analysis job: ${job.kind}`)
        if (context.signal.aborted) throw new Error('analysis interrupted')
        await handler(job.payload, {...context, checkpointValue:job.checkpoint, jobId:job.id})
      }
    })
  }
  enqueue(job) { const result = this.queue.enqueue(job); this.scheduler.notifyWork(); return result }
  setState(state, since) { this.scheduler.setState(state, since) }
  stop() { this.scheduler.stop() }
}
module.exports = { AnalysisExecutor }
