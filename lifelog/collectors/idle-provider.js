'use strict'

// IdleProvider：系统活动状态检测（active / idle / locked / sleep / paused / unknown）。
//
// 参考 references/aw-watcher-afk（afk.py + windows.py）的做法：
//  1) 只读取“距最后一次输入多少秒”这一个数值，绝不读取按键/鼠标的具体内容；
//  2) 空闲阈值 timeout 默认 180 秒，超时才判定为 AFK；
//  3) 进入 AFK 时事件起点回溯到最后一次输入时间（last_input），而不是检测时刻；
//  4) 锁屏直接判定离开，且锁屏触发时不把锁屏前的空闲时间重复算进去；
//  5) 恢复活动时起点用最后一次输入时间；连续离开时段用独立的 awaySince 表达，
//     不靠改写状态起点去“凑单调”。
//
// 与 aw-watcher-afk 的差异（Electron 环境）：
//  - 用 Electron powerMonitor 替代原生钩子，不新增常驻 EXE；
//  - 除 active/idle 外区分 locked / sleep / paused / unknown；
//  - 状态优先级 paused > sleep > locked > idle > active，检测失败统一返回 unknown。

const { EventEmitter } = require('events')
const { STATES } = require('../activity-sample')

/** 默认 AFK 阈值（秒），与 aw-watcher-afk 的 timeout 默认值一致 */
const DEFAULT_ACTIVE_THRESHOLD_SECONDS = 180
/** 默认检测间隔（毫秒） */
const DEFAULT_POLL_INTERVAL_MS = 2000
/** 间隔下限，防止误配置成 0 造成空转 */
const MIN_POLL_INTERVAL_MS = 250

/** 采样来源 */
const IDLE_SOURCES = Object.freeze({
  STARTUP: 'power-monitor:startup',
  POLL: 'power-monitor:poll',
  LOCK: 'power-monitor:lock',
  UNLOCK: 'power-monitor:unlock',
  SUSPEND: 'power-monitor:suspend',
  RESUME: 'power-monitor:resume',
  PAUSED: 'lifecycle:paused',
  ERROR: 'power-monitor:error'
})

/** powerMonitor 上需要监听的四个系统事件 */
const POWER_EVENTS = Object.freeze(['lock-screen', 'unlock-screen', 'suspend', 'resume'])

/**
 * 连续离开状态：idle / locked / sleep / paused。
 * 在这些状态之间切换时 awaySince 保持不变，回到 active 才清零，
 * 用于表达“从哪一刻起一直不在”，与各状态自身的 stateSince 分离。
 */
const AWAY_STATES = new Set([STATES.IDLE, STATES.LOCKED, STATES.SLEEP, STATES.PAUSED])

class IdleProvider extends EventEmitter {
  /**
   * @param {object} options
   * @param {number} [options.activeThresholdSeconds=180] AFK 阈值（秒）
   * @param {number} [options.pollIntervalMs=2000] 检测间隔（毫秒）
   * @param {object} [options.powerMonitor] 注入的 powerMonitor（默认惰性取 electron.powerMonitor）
   * @param {object} [options.logger] 日志器
   */
  constructor(options = {}) {
    super()
    const rawThreshold = options.activeThresholdSeconds ?? options.thresholdSeconds
    this.thresholdSeconds = normalizeThreshold(rawThreshold)
    this.thresholdSource = isPositiveNumber(rawThreshold) ? 'option' : 'default'
    this.pollIntervalMs = normalizePollInterval(options.pollIntervalMs)
    this.logger = options.logger || console

    // powerMonitor 可注入：测试用假实现，生产惰性 require('electron')
    this._autoLoadMonitor = options.powerMonitor === undefined
    this._monitor = this._autoLoadMonitor ? null : options.powerMonitor || null
    this._monitorError = this._autoLoadMonitor
      ? null
      : this._monitor
        ? null
        : 'powerMonitor 未注入或为空'

    this._bound = {
      'lock-screen': () => this._onLockScreen(),
      'unlock-screen': () => this._onUnlockScreen(),
      suspend: () => this._onSuspend(),
      resume: () => this._onResume()
    }
    this._attached = false
    // 实际注册监听器的 monitor 实例：_monitor 可能被置空，清理时不能依赖它
    this._attachedMonitor = null
    this._timer = null
    this._running = false

    // 系统状态标记：仅由 powerMonitor 事件驱动，不来自输入内容
    this._paused = false
    this._pausedAt = null
    this._pauseReason = null
    this._sleeping = false
    this._sleepAt = null
    this._locked = false
    this._lockedAt = null
    // 唤醒/解锁/恢复后置位：首次成功检测前不认为状态已恢复
    this._needsRecheck = false

    this._state = STATES.UNKNOWN
    this._since = null
    this._awaySince = null
    this._lastIdleSeconds = null
    this._last = null
    this._transitions = []
    this._stats = {
      samples: 0,
      changes: 0,
      failures: 0,
      consecutiveFailures: 0,
      idleStateErrors: 0,
      rechecks: 0,
      lastError: null,
      lastSampleAt: null,
      lastChangeAt: null,
      lastSuccessAt: null
    }
  }

  /** 启动检测：挂监听 + 立即采样一次 + 周期采样 */
  async start() {
    if (this._running) return this.health()
    this._running = true
    const monitor = this._resolveMonitor()
    if (!monitor) {
      this.logger.error?.('[lifelog] 活动状态检测不可用:', this._monitorError)
    } else if (!this._attach(monitor)) {
      // 事件通道不可用：仍以轮询继续检测，health 会暴露原因
      this.logger.error?.('[lifelog] 活动状态事件通道不可用，仅轮询:', this._monitorError)
    }
    this.sample(IDLE_SOURCES.STARTUP)
    this._timer = setInterval(() => this.sample(IDLE_SOURCES.POLL), this.pollIntervalMs)
    this._timer.unref?.()
    this.logger.info?.(
      '[lifelog] 活动状态检测已启动（阈值 %ds，间隔 %dms）',
      this.thresholdSeconds,
      this.pollIntervalMs
    )
    return this.health()
  }

  /** 停止检测并移除全部 powerMonitor 监听器 */
  async stop() {
    const wasRunning = this._running
    this._running = false
    if (this._timer) clearInterval(this._timer)
    this._timer = null
    this._detach()
    // 锁屏/睡眠标记随进程停止失效，重启后由事件与采样重新建立
    this._locked = false
    this._lockedAt = null
    this._sleeping = false
    this._sleepAt = null
    this._needsRecheck = false
    if (wasRunning) this.logger.info?.('[lifelog] 活动状态检测已停止')
  }

  /**
   * 采样一次系统活动状态。永不抛出：检测失败返回 unknown。
   * @param {string} source 触发来源
   * @returns {{timestamp:number,state:string,idleSeconds:number|null,source:string,stateSince:number|null}}
   */
  sample(source = IDLE_SOURCES.POLL) {
    const detectedAt = Date.now()
    let state = STATES.UNKNOWN
    let idleSeconds = null
    let src = source
    let readError = null
    let degraded = false

    if (this._paused) {
      // 优先级最高：暂停时不做任何系统读取
      state = STATES.PAUSED
    } else if (this._sleeping) {
      state = STATES.SLEEP
    } else {
      const monitor = this._resolveMonitor()
      // 系统事件已明确报告的锁屏，优先级高于“monitor 不可用/读数失败”
      let lockedConfirmed = this._locked
      if (monitor) {
        let idleState = null
        try {
          idleState = readIdleState(monitor, this.thresholdSeconds)
        } catch (e) {
          // 系统状态枚举读取失败不致命：仍可用空闲秒数判定
          this._stats.idleStateErrors += 1
          degraded = true
        }
        if (idleState === 'locked') lockedConfirmed = true
        try {
          idleSeconds = readIdleSeconds(monitor)
        } catch (e) {
          readError = e && e.message ? e.message : String(e)
        }
      } else {
        readError = this._monitorError || 'powerMonitor 不可用'
      }
      if (lockedConfirmed) state = STATES.LOCKED
      else if (readError) state = STATES.UNKNOWN
      else state = idleSeconds >= this.thresholdSeconds ? STATES.IDLE : STATES.ACTIVE
    }

    if (readError) {
      // 读数失败只影响可读性：已确认的锁屏不被覆盖为 unknown
      src = state === STATES.LOCKED ? source : IDLE_SOURCES.ERROR
      this._stats.failures += 1
      this._stats.consecutiveFailures += 1
      this._stats.lastError = readError
      this.logger.error?.(
        '[lifelog] 活动状态检测失败:',
        readError,
        state === STATES.LOCKED ? '（锁屏已确认，保持 locked）' : ''
      )
    } else {
      this._stats.consecutiveFailures = 0
      this._stats.lastError = null
      this._stats.lastSuccessAt = detectedAt
      this._lastIdleSeconds = idleSeconds
    }

    if (state !== STATES.UNKNOWN && this._needsRecheck) {
      // 唤醒/解锁/恢复后的首次有效判定：状态已按系统实际情况重新确认
      this._needsRecheck = false
      this._stats.rechecks += 1
    }

    this._stats.samples += 1
    this._stats.lastSampleAt = detectedAt

    const previousState = this._state
    const changed = state !== previousState
    if (changed) {
      this._state = state
      this._since = computeStateSince({
        state,
        previousState,
        previousSince: this._since,
        detectedAt,
        idleSeconds,
        lockedAt: this._lockedAt,
        sleepAt: this._sleepAt,
        pausedAt: this._pausedAt
      })
      this._stats.changes += 1
      this._stats.lastChangeAt = detectedAt
      // 连续离开时段：idle → locked → sleep 之间保持不变，回到 active 才清零
      if (state === STATES.ACTIVE) this._awaySince = null
      else if (AWAY_STATES.has(state) && this._awaySince == null) this._awaySince = this._since
      const transition = {
        state,
        previousState,
        stateSince: this._since,
        awaySince: this._awaySince,
        detectedAt,
        idleSeconds,
        source: src,
        backdatedMs: detectedAt - this._since
      }
      this._transitions.push(transition)
      if (this._transitions.length > 100) this._transitions.shift()
      this.logger.info?.(
        '[lifelog] 活动状态 %s → %s（状态起点回溯 %dms，连续离开起点 %s，来源 %s）',
        previousState,
        state,
        transition.backdatedMs,
        this._awaySince == null ? '无' : new Date(this._awaySince).toISOString(),
        src
      )
    }

    const sample = {
      timestamp: detectedAt,
      state,
      idleSeconds,
      source: src,
      stateSince: this._since,
      awaySince: this._awaySince
    }
    const meta = {
      previousState,
      changed,
      stateSince: this._since,
      awaySince: this._awaySince,
      detectedAt,
      idleSeconds,
      source: src,
      degraded,
      backdatedMs: this._since == null ? 0 : detectedAt - this._since
    }
    this._last = sample
    this.emit('sample', sample, meta)
    if (changed) this.emit('change', sample, meta)
    return sample
  }

  /** 主动暂停（例如用户手动「离开」）：暂停期间不读取系统状态 */
  pause(reason = 'manual') {
    if (this._paused) return this.health()
    this._paused = true
    this._pausedAt = Date.now()
    this._pauseReason = reason
    this.sample(IDLE_SOURCES.PAUSED)
    return this.health()
  }

  /** 取消暂停：必须重新检测系统状态，不直接判为 active */
  unpause() {
    if (!this._paused) return this.health()
    this._paused = false
    this._pausedAt = null
    this._pauseReason = null
    this._needsRecheck = true
    this.sample(IDLE_SOURCES.POLL)
    return this.health()
  }

  health() {
    return {
      ok:
        this._running &&
        Boolean(this._monitor) &&
        this._state !== STATES.UNKNOWN &&
        this._stats.consecutiveFailures < 5,
      running: this._running,
      state: this._state,
      stateSince: this._since,
      awaySince: this._awaySince,
      idleSeconds: this._lastIdleSeconds,
      thresholdSeconds: this.thresholdSeconds,
      thresholdSource: this.thresholdSource,
      pollIntervalMs: this.pollIntervalMs,
      monitorAvailable: Boolean(this._monitor),
      monitorError: this._monitorError,
      attached: this._attached,
      listeners: this._listenerCount(),
      paused: this._paused,
      pauseReason: this._pauseReason,
      locked: this._locked,
      sleeping: this._sleeping,
      awaitingRecheck: this._needsRecheck,
      samples: this._stats.samples,
      changes: this._stats.changes,
      failures: this._stats.failures,
      consecutiveFailures: this._stats.consecutiveFailures,
      idleStateErrors: this._stats.idleStateErrors,
      rechecks: this._stats.rechecks,
      lastError: this._stats.lastError,
      lastSampleAt: this._stats.lastSampleAt,
      lastChangeAt: this._stats.lastChangeAt,
      lastSuccessAt: this._stats.lastSuccessAt,
      last: this._last,
      transitions: this._transitions.slice(-10)
    }
  }

  /** 最近的状态变化记录（默认 20 条） */
  recentTransitions(limit = 20) {
    return this._transitions.slice(-limit)
  }

  // ---------- 内部 ----------

  _resolveMonitor() {
    if (this._monitor) return this._monitor
    if (!this._autoLoadMonitor) return null
    try {
      // 惰性加载：纯 Node 环境（测试）不会依赖 Electron 运行时
      const electron = require('electron')
      const monitor = electron && electron.powerMonitor
      if (!monitor) {
        this._monitorError = 'electron.powerMonitor 不可用'
        return null
      }
      this._monitor = monitor
      this._monitorError = null
      return monitor
    } catch (e) {
      this._monitorError = e && e.message ? e.message : String(e)
      return null
    }
  }

  _attach(monitor) {
    if (this._attached) return true
    if (!monitor || typeof monitor.on !== 'function') {
      this._monitorError = 'powerMonitor 不支持事件监听'
      return false
    }
    const registered = []
    try {
      for (const ev of POWER_EVENTS) {
        monitor.on(ev, this._bound[ev])
        registered.push(ev)
      }
    } catch (e) {
      // 部分注册失败：回滚已注册的监听器，避免泄漏
      this._removeListeners(monitor, registered)
      this._attached = false
      this._monitorError = '事件监听注册失败: ' + (e && e.message ? e.message : String(e))
      this.logger.error?.('[lifelog] 活动状态事件监听注册失败:', this._monitorError)
      return false
    }
    this._attached = true
    this._attachedMonitor = monitor
    this._monitorError = null
    return true
  }

  _detach() {
    // 用注册时的 monitor 引用清理：即使 _monitor 已被置空，也能摘除监听器
    if (this._attachedMonitor) this._removeListeners(this._attachedMonitor, POWER_EVENTS)
    this._attachedMonitor = null
    this._attached = false
  }

  _removeListeners(monitor, events) {
    const off =
      typeof monitor.removeListener === 'function'
        ? monitor.removeListener.bind(monitor)
        : typeof monitor.off === 'function'
          ? monitor.off.bind(monitor)
          : null
    if (!off) return
    for (const ev of events) {
      try {
        off(ev, this._bound[ev])
      } catch (_) {
        // 清理阶段不抛出
      }
    }
  }

  _listenerCount() {
    // 以实际注册监听器的 monitor 为准，_monitor 丢失后仍能反映真实挂载数
    const monitor = this._attachedMonitor
    if (!monitor || typeof monitor.listenerCount !== 'function') return 0
    return POWER_EVENTS.reduce((n, ev) => n + monitor.listenerCount(ev), 0)
  }

  _onLockScreen() {
    this._locked = true
    this._lockedAt = Date.now()
    this.sample(IDLE_SOURCES.LOCK)
  }

  _onUnlockScreen() {
    this._locked = false
    this._lockedAt = null
    // 解锁后必须重新检测：可能立刻有输入（active），也可能没有（仍 idle）
    this._needsRecheck = true
    this.sample(IDLE_SOURCES.UNLOCK)
  }

  _onSuspend() {
    this._sleeping = true
    this._sleepAt = Date.now()
    this.sample(IDLE_SOURCES.SUSPEND)
  }

  _onResume() {
    this._sleeping = false
    this._sleepAt = null
    // 唤醒后立即重新检测系统状态，不直接判定为 active
    this._needsRecheck = true
    this.sample(IDLE_SOURCES.RESUME)
  }
}

/**
 * 计算当前状态的“真实起点”（stateSince）：
 *  - idle：从在场状态首次进入时回溯到最后一次输入时间（同 aw 的 afk_start = last_input），
 *          但不得早于上一段在场区间起点（对照 aw 的 not_afk_start 处理）：
 *          解锁后系统先报“刚有输入”变 active、随后才变 idle 时，回溯会落到 active 段之前；
 *          idle → unknown → idle 时，回溯也会覆盖 unknown 区间。两种情况都夹到上一段起点。
 *          从其它离开状态切回时，本状态从检测时刻开始，更早的连续离开时间由 awaySince 承载。
 *  - active：最后一次输入时间（对应 aw 的 not-afk 从 last_input 开始）；
 *          若该时间早于上一状态起点（暂停后无输入等），说明输入属于上一状态区间，
 *          本段从检测时刻开始（同 aw 的 afk_end = now）。
 *  - locked / sleep / paused：用各自事件时间；若事件时间落在上一状态区间内
 *          （例如睡眠期间已锁屏，唤醒后又回到 locked），本段从检测时刻开始。
 *  - unknown：检测时刻。
 */
function computeStateSince({
  state,
  previousState,
  previousSince,
  detectedAt,
  idleSeconds,
  lockedAt,
  sleepAt,
  pausedAt
}) {
  if (state === STATES.ACTIVE) {
    const lastInput = lastInputAt(detectedAt, idleSeconds)
    if (previousSince != null && lastInput < previousSince) return detectedAt
    return Math.min(lastInput, detectedAt)
  }
  if (state === STATES.IDLE) {
    if (AWAY_STATES.has(previousState)) return detectedAt
    const lastInput = lastInputAt(detectedAt, idleSeconds)
    if (previousSince != null && lastInput < previousSince) return previousSince
    return Math.min(lastInput, detectedAt)
  }
  const eventTime =
    state === STATES.LOCKED
      ? lockedAt
      : state === STATES.SLEEP
        ? sleepAt
        : state === STATES.PAUSED
          ? pausedAt
          : null
  if (eventTime == null) return detectedAt
  if (previousSince != null && eventTime < previousSince) return detectedAt
  return Math.min(eventTime, detectedAt)
}

function lastInputAt(detectedAt, idleSeconds) {
  if (!Number.isFinite(idleSeconds) || idleSeconds < 0) return detectedAt
  return detectedAt - idleSeconds * 1000
}

function readIdleSeconds(monitor) {
  if (typeof monitor.getSystemIdleTime !== 'function') {
    throw new Error('powerMonitor.getSystemIdleTime 不可用')
  }
  const raw = monitor.getSystemIdleTime()
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n) || n < 0) {
    throw new Error('getSystemIdleTime 返回值非法: ' + String(raw))
  }
  return n
}

function readIdleState(monitor, thresholdSeconds) {
  if (typeof monitor.getSystemIdleState !== 'function') return null
  const raw = monitor.getSystemIdleState(Math.round(thresholdSeconds))
  if (typeof raw !== 'string') return null
  const s = raw.toLowerCase()
  return s === 'active' || s === 'idle' || s === 'locked' ? s : null
}

function isPositiveNumber(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
}

function normalizeThreshold(v) {
  return isPositiveNumber(v) ? v : DEFAULT_ACTIVE_THRESHOLD_SECONDS
}

function normalizePollInterval(v) {
  if (!isPositiveNumber(v)) return DEFAULT_POLL_INTERVAL_MS
  return Math.max(MIN_POLL_INTERVAL_MS, Math.round(v))
}

/** 工厂：与 collectors 其他模块保持一致的构造方式 */
function createIdleProvider(options = {}) {
  return new IdleProvider(options)
}

module.exports = {
  IdleProvider,
  createIdleProvider,
  DEFAULT_ACTIVE_THRESHOLD_SECONDS,
  DEFAULT_POLL_INTERVAL_MS,
  MIN_POLL_INTERVAL_MS,
  IDLE_SOURCES,
  POWER_EVENTS
}
