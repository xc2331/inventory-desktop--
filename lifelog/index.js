'use strict'

// LifeLog 模块入口（本轮范围：窗口采集双通道 + IPC，不含浏览器深度识别/AI/UI/存储）
// 使用方式（Electron 主进程）：
//   const { startLifeLog } = require('../lifelog')
//   const lifelog = startLifeLog()
//   lifelog.onSample((sample, meta) => { ... })
//   app.on('will-quit', () => lifelog.stop())

const { EventEmitter } = require('events')
const { WindowProvider } = require('./collectors/window-provider')
const { WinEventClient } = require('./collectors/win-event-client')
const { WindowActivityCollector } = require('./collectors/window-collector')
const { IdleProvider } = require('./collectors/idle-provider')
const { recognizeWindow } = require('./context')
const activity = require('./activity-sample')

const { STATES } = activity

/** 这些状态下暂停窗口与浏览器 URL 采集（锁屏/休眠/手动暂停） */
const SUSPENDED_STATES = new Set([STATES.LOCKED, STATES.SLEEP, STATES.PAUSED])
/** 这些状态正常采集，只把状态标记随样本带出 */
const MARKED_STATES = new Set([STATES.ACTIVE, STATES.IDLE, STATES.UNKNOWN])

// 上下文/状态历史（任务08-B）：文件事件按“文件修改时间”回查当时的前台窗口与活动状态，
// 避免编辑器保存后用户已切走窗口、却用新窗口解释旧写入。
const HISTORY_MAX = 200
const HISTORY_TTL_MS = 10 * 60 * 1000
/** 事件时间早于上下文历史这么久，判定为上下文过期，不做关联（宁可 null 也不猜） */
const CONTEXT_STALE_MS = 2 * 60 * 1000

/** 取历史上“不晚于 ts”的最后一条记录 */
function latestAtOrBefore(list, ts) {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].ts <= ts) return list[i]
  }
  return null
}

class LifeLog extends EventEmitter {
  constructor(options = {}) {
    super()
    this.logger = options.logger || console
    this.stateStore = options.stateStore || null
    this.provider = options.provider || new WindowProvider({ logger: this.logger })
    this.watcher = options.watcher === null
      ? null
      : options.watcher || new WinEventClient({ logger: this.logger })
    this.collector = new WindowActivityCollector({
      provider: this.provider,
      watcher: this.watcher,
      pollIntervalMs: options.pollIntervalMs,
      logger: this.logger
    })
    // 活动状态检测：复用已冻结的 IdleProvider（04-A），此处只做适配与门控
    this.idle = options.idle || new IdleProvider({
      activeThresholdSeconds: options.activeThresholdSeconds,
      pollIntervalMs: options.idlePollIntervalMs,
      logger: this.logger
    })
    this._started = false
    this._state = null
    this._stateSince = null
    this._awaySince = null
    this._idleSeconds = null
    this._initialPersisted = false
    this._persistFailed = false
    this._suspended = false
    this._gateReason = null
    this._gateApplied = null

    // 文件活动（任务08-B）：只在配置了监听目录时才创建，默认空列表不扫全盘
    this._contextHistory = []
    this._stateHistory = []
    this.fileWatcher = null
    this._fileWatchRoots = []
    this._initFileWatcher(options)

    this.collector.on('sample', (sample, meta) => {
      // 先附加应用上下文（任务07-B），再广播：订阅方拿到的样本已带 context
      this._attachContext(sample, meta)
      this._recordContext(sample)
      this.emit('sample', sample, meta)
      if (meta.changed) this.emit('change', sample, meta)
    })
    this.collector.on('sample-error', (info) => this.emit('sample-error', info))
    this.collector.on('channel', (info) => this.emit('channel', info))
    this.collector.on('native-event', (e) => this.emit('native-event', e))

    // 所有状态回调都包 try/catch：任何异常都不得冒泡到主进程
    this._onIdleSampleBound = (sample, meta) => {
      try {
        this._applyState(sample, meta)
      } catch (e) {
        this.logger.warn?.('[lifelog] 状态处理异常（已忽略）:', e && e.message)
      }
    }
    this.idle.on('sample', this._onIdleSampleBound)
  }

  async start() {
    if (this._started) return this.health()
    this._started = true
    await this.collector.start()
    // 状态检测在窗口采集之后启动：首次采样同步触发，完成初始状态落库与采集门控
    try {
      await this.idle.start()
    } catch (e) {
      this.logger.error?.('[lifelog] 活动状态检测启动失败（窗口采集继续）:', e && e.message)
    }
    // 文件活动监听最后启动：此时窗口上下文与活动状态已有初值，可正确关联
    await this._startFileWatcher()
    return this.health()
  }

  async stop() {
    if (!this._started) return
    this._started = false
    // 先停文件监听：退出后不再产生任何文件事件（期间 pending 事件直接丢弃）
    if (this.fileWatcher) {
      try {
        await this.fileWatcher.stop()
      } catch (e) {
        this.logger.warn?.('[lifelog] 文件活动监听停止异常（已忽略）:', e && e.message)
      }
    }
    try {
      this.idle.removeListener('sample', this._onIdleSampleBound)
      await this.idle.stop()
    } catch (e) {
      this.logger.warn?.('[lifelog] 活动状态检测停止异常（已忽略）:', e && e.message)
    }
    // 登记真实停止时间：日报统计不会把退出后的空档继续算进 active/idle
    try {
      const res = this.stateStore && this.stateStore.close ? this.stateStore.close('app-quit') : null
      if (res && res.ok) this.logger.info?.('[lifelog] 已登记退出时间 %d', res.ts)
    } catch (e) {
      this.logger.warn?.('[lifelog] 登记退出时间异常（已忽略）:', e && e.message)
    }
    await this.collector.stop()
    this.removeAllListeners()
  }

  /** 当前活动状态快照 */
  state() {
    return {
      state: this._state,
      stateSince: this._stateSince,
      awaySince: this._awaySince,
      idleSeconds: this._idleSeconds,
      suspended: this._suspended
    }
  }

  /** 当前采集门控快照 */
  gate() {
    return {
      suspended: this._suspended,
      reason: this._gateReason,
      state: this._state
    }
  }

  /** 手动暂停采集（用户主动离开） */
  pause(reason = 'manual') {
    if (this.idle && typeof this.idle.pause === 'function') this.idle.pause(reason)
    return this.state()
  }

  /** 取消手动暂停：必须重新检测系统状态，不直接判为 active */
  resume() {
    if (this.idle && typeof this.idle.unpause === 'function') this.idle.unpause()
    return this.state()
  }

  /** 订阅状态变化；返回取消函数 */
  onState(handler) {
    this.on('state', handler)
    return () => this.removeListener('state', handler)
  }

  /** 订阅采集门控；订阅时立即回调一次当前门控，避免漏掉启动初期的状态 */
  onGate(handler) {
    this.on('gate', handler)
    try {
      handler(this.gate())
    } catch (e) {
      this.logger.warn?.('[lifelog] 门控回调异常（已忽略）:', e && e.message)
    }
    return () => this.removeListener('gate', handler)
  }

  health() {
    return {
      started: this._started,
      state: this.state(),
      gate: this.gate(),
      idle: this.idle ? this.idle.health() : null,
      collector: this.collector.health(),
      files: this.fileWatcher ? this.fileWatcher.health() : null
    }
  }

  /** 订阅采样；返回取消函数 */
  onSample(handler) {
    this.on('sample', handler)
    return () => this.removeListener('sample', handler)
  }

  /** 订阅文件活动（任务08-B）；返回取消函数 */
  onFileActivity(handler) {
    this.on('file-activity', handler)
    return () => this.removeListener('file-activity', handler)
  }

  recentSamples(limit) {
    return this.collector.recentSamples(limit)
  }

  // ---------- 应用上下文（任务07-B，内部） ----------

  /**
   * 给窗口样本附加应用上下文：只在原始样本上追加 context 字段，
   * 采集字段（timestamp/app/pid/windowId/title/url/filePath/projectPath/state/source/quality）原样保留。
   * 识别异常不影响采样，context 置 null。
   */
  _attachContext(sample, meta) {
    if (!sample) return null
    try {
      sample.context = recognizeWindow(sample, meta || {})
    } catch (e) {
      sample.context = null
      this.logger.warn?.('[lifelog] 应用上下文识别异常（已忽略）:', e && e.message)
    }
    return sample.context
  }

  // ---------- 上下文/状态历史（任务08-B，内部） ----------

  /** 记录一条窗口上下文历史，供文件事件按时间回查 */
  _recordContext(sample) {
    if (!sample) return
    try {
      this._contextHistory.push({ ts: sample.timestamp, ctx: sample.context || null })
      this._trimHistory(this._contextHistory)
    } catch (e) {
      /* 历史记录失败不影响采集 */
    }
  }

  _trimHistory(list) {
    while (list.length > HISTORY_MAX) list.shift()
    const cutoff = Date.now() - HISTORY_TTL_MS
    while (list.length > 1 && list[0].ts < cutoff) list.shift()
  }

  /**
   * 取 ts（文件修改时间）时刻的前台上下文。
   * 上下文比事件旧太多时返回 null：宁可标成“无上下文”，也不用过期窗口猜归属。
   */
  contextAt(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return null
    const hit = latestAtOrBefore(this._contextHistory, ts)
    if (!hit) return null
    if (ts - hit.ts > CONTEXT_STALE_MS) return null
    return hit.ctx || null
  }

  /** 取 ts 时刻的活动状态（idle/locked/sleep/paused 用于判定后台写入） */
  stateAt(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return null
    const hit = latestAtOrBefore(this._stateHistory, ts)
    return hit ? hit.state : null
  }

  // ---------- 文件活动（任务08-B，内部） ----------

  /**
   * 创建文件活动监听。监听目录来自 settings.json（默认空列表）：
   * 没配置就不创建、不扫盘；配置了也只监听这些目录。
   * 允许 options.fileWatcher 直接注入（测试用），传 null 表示显式禁用。
   */
  _initFileWatcher(options) {
    if (options.fileWatcher === null) return
    if (options.fileWatcher) {
      this.fileWatcher = options.fileWatcher
      this._fileWatchRoots = (options.fileWatcher.roots || []).slice()
      this._bindFileWatcher()
      return
    }
    const cfg = options.fileWatch || {}
    const roots = Array.isArray(cfg.roots)
      ? cfg.roots.filter((p) => typeof p === 'string' && p.trim())
      : []
    if (!roots.length) return
    try {
      const { FileActivityWatcher } = require('./files')
      const watchOptions = {
        roots,
        logger: this.logger,
        // 按事件时间回查：写入时刻的窗口/状态，而不是事件到达时的
        contextAt: (ts) => this.contextAt(ts),
        stateAt: (ts) => this.stateAt(ts)
      }
      // 只透传显式配置的阈值，未配置时沿用模块默认值
      for (const key of ['mergeWindowMs', 'burstWindowMs', 'burstThreshold', 'depth', 'maxPending']) {
        if (cfg[key] !== undefined && cfg[key] !== null) watchOptions[key] = cfg[key]
      }
      this.fileWatcher = new FileActivityWatcher(watchOptions)
      this._fileWatchRoots = this.fileWatcher.roots.slice()
      this._bindFileWatcher()
    } catch (e) {
      this.fileWatcher = null
      this.logger.warn?.('[lifelog] 文件活动监听初始化失败（其余采集继续）:', e && e.message)
    }
  }

  _bindFileWatcher() {
    this.fileWatcher.on('activity', (act) => {
      try {
        this.emit('file-activity', act)
      } catch (e) {
        this.logger.warn?.('[lifelog] 文件活动广播异常（已忽略）:', e && e.message)
      }
    })
  }

  async _startFileWatcher() {
    if (!this.fileWatcher) return
    try {
      await this.fileWatcher.start()
      // 启动时已在锁屏/休眠/暂停：先挂起，恢复后再产出
      if (this._gateApplied) this.fileWatcher.pause(this._gateReason || 'state')
      this.logger.info?.(`[lifelog] 文件活动监听已启动：${this._fileWatchRoots.length} 个目录`)
    } catch (e) {
      this.logger.warn?.('[lifelog] 文件活动监听启动失败（其余采集继续）:', e && e.message)
    }
  }

  // ---------- 状态与门控（内部） ----------

  /**
   * 应用一次状态采样：更新状态、写库（仅变化时）、驱动采集门控。
   * 由 IdleProvider 的 sample 事件驱动，异常由订阅处兜底。
   */
  _applyState(sample, meta) {
    if (!sample || !sample.state) return
    const previous = this._state
    // 启动后的第一条状态必须落库（即使与库中上一条相同），保证时间线连续
    const initial = !this._initialPersisted
    const changed = initial || sample.state !== previous

    this._state = sample.state
    this._stateSince = sample.stateSince == null ? null : sample.stateSince
    this._awaySince = sample.awaySince == null ? null : sample.awaySince
    this._idleSeconds = sample.idleSeconds == null ? null : sample.idleSeconds
    // 状态历史：文件事件按时间回查当时是否离开（idle/locked/sleep/paused）
    this._stateHistory.push({ ts: sample.timestamp, state: sample.state })
    this._trimHistory(this._stateHistory)

    // 状态标记先于门控更新，恢复采集时的首个样本才能带上正确状态
    if (MARKED_STATES.has(sample.state)) {
      try {
        this.collector.setActivityState(sample.state)
      } catch (e) {
        this.logger.warn?.('[lifelog] 状态标记失败（已忽略）:', e && e.message)
      }
    }

    if (changed) {
      this._initialPersisted = true
      this._persistState(sample, meta, initial)
      this.emit('state', this.state(), {
        previousState: previous,
        initial,
        source: sample.source
      })
    } else {
      // 状态没变时合并重试之前写库失败的事件，不产生重复行
      this._retryPersist()
    }

    this._applyGate()
  }

  /** 只在挂起/恢复切换时动作：active/idle/unknown 采集，locked/sleep/paused 暂停 */
  _applyGate() {
    const suspended = SUSPENDED_STATES.has(this._state)
    if (this._gateApplied === suspended) return
    this._gateApplied = suspended
    this._suspended = suspended
    this._gateReason = suspended ? `state:${this._state}` : null
    try {
      if (suspended) {
        this.collector.suspend(this._gateReason)
        // 文件监听同样挂起：锁屏/暂停期间的写入不产出（监听本身保留，不重建索引）
        if (this.fileWatcher) this.fileWatcher.pause(this._gateReason)
      } else {
        this.collector.resume(`state:${this._state}`)
        if (this.fileWatcher) this.fileWatcher.resume()
      }
    } catch (e) {
      this.logger.warn?.('[lifelog] 采集门控切换失败（已忽略）:', e && e.message)
    }
    this.emit('gate', this.gate())
  }

  _persistState(sample, meta, initial) {
    const store = this.stateStore
    if (!store || typeof store.save !== 'function') return
    try {
      const res = store.save({
        ts: sample.timestamp,
        state: sample.state,
        stateSince: sample.stateSince,
        awaySince: sample.awaySince,
        idleSeconds: sample.idleSeconds,
        source: sample.source,
        previousState: meta && meta.previousState,
        initial
      })
      if (res && res.inserted) {
        this._persistFailed = false
        return
      }
      if (res && res.reason === 'db-error') {
        this._persistFailed = true
        this.logger.warn?.('[lifelog] 状态事件未落库，将在下次采样重试:', sample.state)
      }
    } catch (e) {
      this._persistFailed = true
      this.logger.warn?.('[lifelog] 状态写库异常（已忽略）:', e && e.message)
    }
  }

  /** 补写断库期间暂存的状态事件；失败则保留标记等下次采样再试 */
  _retryPersist() {
    if (!this._persistFailed || !this.stateStore || typeof this.stateStore.flush !== 'function') return
    try {
      const res = this.stateStore.flush()
      if (!res || !res.pending) this._persistFailed = false
    } catch (e) {
      // 保留失败标记，继续等下一次采样
    }
  }
}

let _instance = null

/** 单例：主进程内只允许一套采集，避免双份轮询与双份事件进程 */
function startLifeLog(options = {}) {
  if (_instance) return _instance
  _instance = new LifeLog(options)
  _instance.start().catch((e) => {
    (options.logger || console).error?.('[lifelog] 启动失败:', e && e.message)
  })
  return _instance
}

function getLifeLog() {
  return _instance
}

async function stopLifeLog() {
  if (!_instance) return
  const inst = _instance
  _instance = null
  await inst.stop()
}

module.exports = {
  LifeLog,
  startLifeLog,
  stopLifeLog,
  getLifeLog,
  WindowProvider,
  WinEventClient,
  WindowActivityCollector,
  activity
}
