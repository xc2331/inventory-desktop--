'use strict'

// WindowActivityCollector：双通道协作的唯一采样入口。
//  - 事件通道：win-event.exe 前台切换/标题变化 → 立即采样（毫秒级响应）
//  - 轮询通道：每 2 秒一次低频兜底，补偿事件丢失并周期性校验
// 两条通道都走同一个 requestSample()，产出统一的 ActivitySample，不做二次写库。

const { EventEmitter } = require('events')
const { createSample, isSameWindow, STATES, QUALITY } = require('../activity-sample')

const SOURCE_EVENT_FG = 'win-event:foreground'
const SOURCE_EVENT_TITLE = 'win-event:title'
const SOURCE_POLL = 'poll'

class WindowActivityCollector extends EventEmitter {
  constructor(options = {}) {
    super()
    this.provider = options.provider
    this.watcher = options.watcher
    this.logger = options.logger || console
    this.pollIntervalMs = options.pollIntervalMs ?? 2000
    this.foregroundThrottleMs = options.foregroundThrottleMs ?? 150
    this.titleThrottleMs = options.titleThrottleMs ?? 300
    this.maxSamples = options.maxSamples ?? 200

    this._timer = null
    this._inFlight = false
    this._pending = null
    this._lastEventSampleAt = 0
    this._last = null
    this._running = false
    this._recent = []
    // 采集门控（任务04-B）：锁屏/休眠/手动暂停时挂起，不重建 win-event.exe
    this._suspended = false
    this._suspendReason = null
    // 代次：suspend/resume 时自增，用于丢弃暂停前启动的过期异步采样结果
    this._generation = 0
    // 当前活动状态标记（active / idle / unknown），随样本一起产出
    this._activityState = STATES.ACTIVE
    this._stats = {
      samples: 0,
      changes: 0,
      failures: 0,
      throttled: 0,
      eventTriggered: 0,
      pollTriggered: 0,
      totalLatencyMs: 0,
      lastSampleAt: null,
      lastChangeAt: null,
      lastError: null,
      lastEventLatencyMs: null
    }
    this._onWatcherEventBound = (e) => this._onWatcherEvent(e)
    this._onWatcherReadyBound = () => this.requestSample(SOURCE_EVENT_FG, 'watcher-ready')
    this._onWatcherDownBound = (info) => this.emit('channel', { channel: 'win-event', state: 'down', ...info })
    this._onWatcherRestartBound = (info) => this.emit('channel', { channel: 'win-event', state: 'restarting', ...info })
  }

  async start() {
    if (this._running) return this.health()
    this._running = true
    this._suspended = false
    this._suspendReason = null
    await this.provider.init()
    if (this.watcher) {
      this.watcher.on('event', this._onWatcherEventBound)
      this.watcher.on('ready', this._onWatcherReadyBound)
      this.watcher.on('down', this._onWatcherDownBound)
      this.watcher.on('restart', this._onWatcherRestartBound)
      this.watcher.start()
    }
    this.requestSample(SOURCE_POLL, 'startup')
    this._timer = setInterval(() => this.requestSample(SOURCE_POLL, 'poll'), this.pollIntervalMs)
    this.logger.info?.('[lifelog] 窗口采集已启动，轮询间隔 %dms', this.pollIntervalMs)
    return this.health()
  }

  async stop() {
    if (!this._running) return
    this._running = false
    this._suspended = false
    this._suspendReason = null
    // 代次自增：让停止前启动的异步采样结果自然过期
    this._generation += 1
    if (this._timer) clearInterval(this._timer)
    this._timer = null
    if (this.watcher) {
      this.watcher.removeListener('event', this._onWatcherEventBound)
      this.watcher.removeListener('ready', this._onWatcherReadyBound)
      this.watcher.removeListener('down', this._onWatcherDownBound)
      this.watcher.removeListener('restart', this._onWatcherRestartBound)
      await this.watcher.stop()
    }
    this.logger.info?.('[lifelog] 窗口采集已停止')
  }

  /**
   * 挂起采集（锁屏 / 休眠 / 手动暂停）：只清理周期定时器，
   * 不重启 win-event.exe、不改变采集口径；恢复后定时器重建并立即补采一次。
   */
  suspend(reason = 'gate') {
    if (this._suspended) return this.health()
    this._suspended = true
    this._suspendReason = reason
    this._generation += 1
    if (this._timer) clearInterval(this._timer)
    this._timer = null
    this._pending = null
    this.logger.info?.('[lifelog] 窗口采集已挂起（%s）', reason)
    return this.health()
  }

  /** 恢复采集：重建周期定时器并立即采样一次，保证恢复后第一帧不等到下个周期 */
  resume(reason = 'gate') {
    if (!this._suspended) return this.health()
    this._suspended = false
    this._suspendReason = null
    this._generation += 1
    if (!this._running) return this.health()
    if (this._timer) clearInterval(this._timer)
    this._timer = setInterval(() => this.requestSample(SOURCE_POLL, 'poll'), this.pollIntervalMs)
    this.requestSample(SOURCE_POLL, `resume:${reason}`)
    this.logger.info?.('[lifelog] 窗口采集已恢复（%s）', reason)
    return this.health()
  }

  /** 设置当前活动状态标记（active / idle / unknown），只影响样本标记，不改变采集口径 */
  setActivityState(state) {
    if (state === this._activityState) return
    this._activityState = state
    this.logger.info?.('[lifelog] 窗口采集状态标记: %s', state)
  }

  /**
   * 请求一次采样。事件通道有节流；轮询始终放行。
   * @param {string} source 来源标记
   * @param {string} reason 触发原因（仅用于日志）
   */
  requestSample(source, reason) {
    if (!this._running) return
    // 挂起期间忽略事件与轮询：不产生样本，也不留下待处理请求
    if (this._suspended) return
    if (source !== SOURCE_POLL) {
      const now = Date.now()
      const throttle = source === SOURCE_EVENT_TITLE ? this.titleThrottleMs : this.foregroundThrottleMs
      if (now - this._lastEventSampleAt < throttle) {
        this._stats.throttled += 1
        return
      }
      this._lastEventSampleAt = now
    }
    if (this._inFlight) {
      this._pending = { source, reason }
      return
    }
    this._runSample(source, reason)
  }

  health() {
    const avg = this._stats.samples > 0 ? this._stats.totalLatencyMs / this._stats.samples : null
    return {
      ok: this._running && Boolean(this.provider && this.provider.ready),
      running: this._running,
      suspended: this._suspended,
      suspendReason: this._suspendReason,
      activityState: this._activityState,
      pollIntervalMs: this.pollIntervalMs,
      samples: this._stats.samples,
      changes: this._stats.changes,
      failures: this._stats.failures,
      throttled: this._stats.throttled,
      staleDropped: this._stats.staleDropped || 0,
      eventTriggered: this._stats.eventTriggered,
      pollTriggered: this._stats.pollTriggered,
      avgLatencyMs: avg,
      lastEventLatencyMs: this._stats.lastEventLatencyMs,
      lastSampleAt: this._stats.lastSampleAt,
      lastChangeAt: this._stats.lastChangeAt,
      lastError: this._stats.lastError,
      provider: this.provider ? this.provider.health() : null,
      watcher: this.watcher ? this.watcher.health() : null,
      last: this._last
    }
  }

  recentSamples(limit = 20) {
    return this._recent.slice(-limit)
  }

  // ---------- 内部 ----------

  async _runSample(source, reason) {
    const generation = this._generation
    this._inFlight = true
    try {
      if (this.provider && !this.provider.ready) await this.provider.init()
      // 采样启动后被挂起/重启：本次结果已过期，直接丢弃，不产出样本
      if (generation !== this._generation || this._suspended) {
        this._stats.staleDropped = (this._stats.staleDropped || 0) + 1
        return
      }
      const t0 = Date.now()
      const res = this.provider.sample()
      if (!res.ok) {
        this._stats.failures += 1
        this._stats.lastError = res.error
        this.emit('sample-error', { source, reason, error: res.error })
        return
      }
      const w = res.window
      const sample = createSample({
        timestamp: res.ts,
        app: w.app,
        pid: w.pid,
        windowId: w.windowId,
        title: w.title,
        url: null,
        filePath: null,
        projectPath: null,
        idleSeconds: null,
        state: this._activityState,
        source,
        quality: pickQuality(w)
      })
      const changed = !isSameWindow(this._last, sample)
      const latencyMs = Date.now() - t0
      this._stats.samples += 1
      this._stats.totalLatencyMs += latencyMs
      this._stats.lastSampleAt = sample.timestamp
      this._stats.lastError = null
      if (source === SOURCE_POLL) this._stats.pollTriggered += 1
      else this._stats.eventTriggered += 1
      if (changed) {
        this._stats.changes += 1
        this._stats.lastChangeAt = sample.timestamp
      }
      this._last = sample
      this._recent.push({ ...sample, changed, latencyMs, exePath: w.exePath })
      if (this._recent.length > this.maxSamples) this._recent.shift()
      this.emit('sample', sample, { changed, reason, latencyMs, exePath: w.exePath })
      if (changed) this.emit('change', sample, { reason })
    } catch (e) {
      this._stats.failures += 1
      this._stats.lastError = e && e.message
      this.emit('sample-error', { source, reason, error: String(e && e.message) })
    } finally {
      this._inFlight = false
      if (this._pending) {
        const p = this._pending
        this._pending = null
        this.requestSample(p.source, p.reason)
      }
    }
  }

  _onWatcherEvent(e) {
    // 挂起期间忽略原生事件：不采样、不广播，恢复后由定时器与下一次切换补齐
    if (this._suspended) return
    if (e.kind === 'foreground') {
      this.requestSample(SOURCE_EVENT_FG, `hwnd:${e.hwnd}`)
      this._stats.lastEventLatencyMs = Date.now() - e.ts
    } else if (e.kind === 'title') {
      this.requestSample(SOURCE_EVENT_TITLE, `title-hwnd:${e.hwnd}`)
    }
    this.emit('native-event', e)
  }
}

function pickQuality(w) {
  if (w.app && w.title && w.pid && w.windowId) return QUALITY.HIGH
  if (w.app && w.pid) return QUALITY.MEDIUM
  return QUALITY.LOW
}

module.exports = { WindowActivityCollector, SOURCE_EVENT_FG, SOURCE_EVENT_TITLE, SOURCE_POLL }
