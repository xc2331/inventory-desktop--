'use strict'

// 浏览器 URL 编排层：把「窗口采样」变成「带 URL 的浏览记录」。
//
// 触发模型（任务05 要求）：
//   1) 窗口切换/标题变化（窗口采集通道的 change/sample 事件）立即触发一次探测；
//   2) 前台仍是浏览器时，每 3 秒补查一次（覆盖 SPA 内部跳转、标签切换后标题未变的情况）；
//   3) 同一 (窗口, 标题) 在去重窗口内不重复探测。
//
// 隐私与降级（任务05 要求）：
//   - 隐私窗口：不探测、不记录 URL，只保留窗口标题；
//   - 取不到 URL：url=null，不猜测，只保留窗口标题；
//   - 默认丢弃 query 与 fragment。
//
// 本文件不修改已通过验收的窗口采集代码，只通过 onSample 订阅消费。

const { EventEmitter } = require('events')
const { createSample, QUALITY } = require('../activity-sample')
const {
  browserKeyOf,
  isPrivateWindow,
  normalizeUrl,
  pageTitleFromWindowTitle
} = require('./url-parse')
// 应用上下文识别（任务07-B）：只消费本记录已有的字段，不额外采集
const { recognizeBrowserRecord } = require('../context')

const DEFAULTS = {
  recheckMs: 3000,
  dedupeMs: 2500,
  keepQuery: false,
  failureBackoffMs: 10000,
  failureThreshold: 3,
  maxRecords: 200,
  // Chromium 偶发把辅助功能树收起来（实测约每几十次探测出现一次），表现为 no-edit。
  // 这不是窗口消失，短暂延迟后会恢复，因此对 no-edit 做一次有限重试。
  retryOnTransient: true,
  retryDelayMs: 600
}

class BrowserUrlCollector extends EventEmitter {
  constructor(options = {}) {
    super()
    if (!options.client) throw new Error('BrowserUrlCollector 需要 client')
    this.client = options.client
    this.logger = options.logger || console
    this.opts = { ...DEFAULTS, ...options }
    this._unsub = null
    this._timer = null
    this._started = false
    // 采集门控（任务04-B）：锁屏/休眠/手动暂停时挂起
    this._suspended = false
    this._suspendReason = null
    // 代次：挂起/恢复时自增，用于丢弃挂起前启动的过期探测结果
    this._generation = 0
    this._last = null // 最近一次窗口样本（用于 3 秒补查）
    this._cache = new Map() // key -> {record, at}
    this._records = []
    this._failStreak = 0
    this._backoffUntil = 0
    this._stats = {
      windowSamples: 0,
      browserSamples: 0,
      probes: 0,
      ok: 0,
      failed: 0,
      privateSkipped: 0,
      deduped: 0,
      rechecks: 0,
      retried: 0,
      records: 0,
      gated: 0,
      staleDropped: 0,
      // 探测期间前台已切走：这批 URL/标题属于旧窗口，丢弃，避免错配到新窗口
      staleWindowDropped: 0,
      lastReason: null
    }
  }

  get running() {
    return this._started
  }

  /**
   * 订阅窗口采集通道。source 需提供 onSample(handler) → 返回取消函数。
   * 传入 lifelog 单例即可，不需要改动已验收的窗口采集模块。
   */
  attach(source) {
    if (!source || typeof source.onSample !== 'function') {
      throw new Error('attach(source) 需要 source.onSample(handler)')
    }
    if (this._unsub) this._unsub()
    this._unsub = source.onSample((sample, meta) => this.handleWindowSample(sample, meta))
    return this
  }

  async start() {
    if (this._started) return this.health()
    this._started = true
    try {
      await this.client.start()
    } catch (e) {
      this._stats.lastReason = e && e.message
      this.logger.error?.('[browser-url] 原生探测进程启动失败:', e && e.message)
    }
    // The user can disable the channel while the native handshake is pending.
    if (!this._started) return this.health()
    if (this._timer) clearInterval(this._timer)
    this._timer = setInterval(() => this._recheck(), this.opts.recheckMs)
    if (this._timer.unref) this._timer.unref()
    return this.health()
  }

  async stop() {
    this._started = false
    this._suspended = false
    this._suspendReason = null
    this._generation += 1
    if (this._timer) {
      clearInterval(this._timer)
      this._timer = null
    }
    if (this._unsub) {
      this._unsub()
      this._unsub = null
    }
    await this.client.stop()
  }

  /**
   * 设置采集挂起状态（锁屏 / 休眠 / 手动暂停）。
   * 挂起：清 3 秒补查定时器、忽略窗口样本、丢弃过期探测结果；
   * 恢复：重建定时器并立即补查一次。browser-probe 进程保持原样，不重启。
   */
  setSuspended(suspended, reason) {
    const next = Boolean(suspended)
    if (this._suspended === next) return this.health()
    this._suspended = next
    this._suspendReason = next ? reason || 'gate' : null
    this._generation += 1
    if (next) {
      if (this._timer) clearInterval(this._timer)
      this._timer = null
      this.logger.info?.('[browser-url] 采集已挂起（%s）', this._suspendReason)
    } else {
      if (this._started) {
        if (this._timer) clearInterval(this._timer)
        this._timer = setInterval(() => this._recheck(), this.opts.recheckMs)
        if (this._timer.unref) this._timer.unref()
        // 恢复后立即补查一次，不等下一个周期
        setImmediate(() => {
          this._recheck().catch(() => {})
        })
      }
      this.logger.info?.('[browser-url] 采集已恢复（%s）', reason || 'gate')
    }
    return this.health()
  }

  /**
   * 消费一个窗口样本（来自窗口采集通道），按需探测并产出浏览记录。
   * 永不抛出；失败一律降级为 url=null。
   */
  async handleWindowSample(sample, meta = {}) {
    if (!sample) return null
    if (this._suspended) {
      this._stats.gated += 1
      return null
    }
    this._stats.windowSamples += 1
    // 窗口采集模块把 exePath 放在 meta 里（sample.filePath 固定为 null），两处都要看
    const exePath = (meta && meta.exePath) || sample.exePath || sample.filePath || null
    const key = browserKeyOf({ app: sample.app, exePath })
    if (!key) {
      this._last = { sample, browserKey: null }
      return null
    }
    this._stats.browserSamples += 1
    // 先登记最新窗口样本再探测：探测期间若前台切走，_last 已指向新窗口，
    // 旧窗口的探测结果会被识别为过期（见 _collect 的存活校验）。
    this._last = { sample, browserKey: key }
    const record = await this._collect(sample, key, meta)
    return record
  }

  recentRecords(limit = 20) {
    return this._records.slice(-limit)
  }

  health() {
    return {
      started: this._started,
      suspended: this._suspended,
      suspendReason: this._suspendReason,
      target: this._last && this._last.browserKey,
      failureStreak: this._failStreak,
      backoffMs: Math.max(0, this._backoffUntil - Date.now()),
      ...this._stats,
      client: this.client.health()
    }
  }

  // ---------- 内部 ----------

  async _collect(sample, browserKey, meta, known) {
    const gen = this._generation
    const hwnd = sample.windowId
    const windowTitle = sample.title || null
    const privateWindow = isPrivateWindow(windowTitle)
    const cacheKey = `${hwnd}|${sample.pid}|${windowTitle}|${privateWindow ? 'p' : 'n'}`

    const cached = this._cache.get(cacheKey)
    if (cached && Date.now() - cached.at < this.opts.dedupeMs) {
      this._stats.deduped += 1
      return cached.record
    }

    if (privateWindow) {
      this._stats.privateSkipped += 1
      const record = this._buildRecord({
        sample,
        browserKey,
        windowTitle,
        privateWindow: true,
        url: null,
        pageTitle: pageTitleFromWindowTitle(windowTitle),
        source: 'private-window',
        probe: null,
        reason: 'private-window'
      })
      return this._emitIfFresh(record, cacheKey, gen)
    }

    if (Date.now() < this._backoffUntil) {
      const record = this._buildRecord({
        sample,
        browserKey,
        windowTitle,
        privateWindow: false,
        url: null,
        pageTitle: pageTitleFromWindowTitle(windowTitle),
        source: 'backoff',
        probe: null,
        reason: 'backoff'
      })
      return this._emitIfFresh(record, cacheKey, gen)
    }

    this._stats.probes += 1
    let res = known || (await this._safeProbe(hwnd, meta))
    if (!res.ok && res.reason === 'no-edit' && this.opts.retryOnTransient) {
      // 控件树短暂不可见：等一下再探一次，仍失败才降级
      this._stats.retried += 1
      await new Promise((r) => setTimeout(r, this.opts.retryDelayMs))
      res = await this._safeProbe(hwnd)
    }
    // 探测期间被挂起/恢复：结果已过期，直接丢弃，不产生记录
    if (gen !== this._generation || this._suspended) {
      this._stats.staleDropped += 1
      return null
    }
    // 探测期间前台已切到别的窗口/标题：地址栏读到的是旧窗口的内容，丢弃
    if (!this._isLiveSample(hwnd, windowTitle)) {
      this._stats.staleWindowDropped += 1
      return null
    }
    let url = null
    let domain = null
    let scheme = null
    let reason = res.ok ? null : res.reason || 'probe-failed'
    if (res.ok) {
      this._stats.ok += 1
      this._failStreak = 0
      const norm = normalizeUrl(res.value, { keepQuery: this.opts.keepQuery })
      if (norm && !norm.internal) {
        url = norm.url
        domain = norm.domain
        scheme = norm.scheme
      } else {
        // 地址栏里是搜索词或浏览器内部页：保留标题，URL 记 null，不猜
        reason = norm && norm.internal ? 'internal-page' : 'not-a-url'
      }
    } else {
      this._stats.failed += 1
      this._failStreak += 1
      this._stats.lastReason = reason
      if (this._failStreak >= this.opts.failureThreshold) {
        this._backoffUntil = Date.now() + this.opts.failureBackoffMs
      }
    }

    const record = this._buildRecord({
      sample,
      browserKey,
      windowTitle,
      privateWindow: false,
      url,
      domain,
      scheme,
      pageTitle: pageTitleFromWindowTitle(windowTitle),
      source: res.ok ? 'uia' : 'window-only',
      probe: { ok: Boolean(res.ok), via: res.via || null, tries: res.tries || 0, ms: res.ms || 0, reason: res.reason || null },
      reason
    })
    return this._emitIfFresh(record, cacheKey, gen)
  }

  /** 3 秒补查：仅当前台仍是浏览器且不在隐私/退避/挂起状态时探测；URL 没变就静默 */
  async _recheck() {
    const last = this._last
    if (!this._started || this._suspended) return
    if (!last || !last.browserKey || !last.sample) return
    if (isPrivateWindow(last.sample.title)) return
    if (Date.now() < this._backoffUntil) return
    const gen = this._generation
    this._stats.rechecks += 1
    const hwnd = last.sample.windowId
    const res = await this._safeProbe(hwnd)
    if (gen !== this._generation || this._suspended) {
      this._stats.staleDropped += 1
      return
    }
    const norm = res.ok ? normalizeUrl(res.value, { keepQuery: this.opts.keepQuery }) : null
    const newUrl = norm && !norm.internal ? norm.url : null
    const prev = this._records.length ? this._records[this._records.length - 1] : null
    if (prev && prev.hwnd === hwnd && prev.url === newUrl) {
      // 无变化：不产生新记录，避免 3 秒一条噪音
      const cacheKey = `${hwnd}|${last.sample.pid}|${last.sample.title}|n`
      if (this._cache.has(cacheKey)) this._cache.get(cacheKey).at = Date.now()
      return
    }
    const cacheKey = `${hwnd}|${last.sample.pid}|${last.sample.title}|n`
    this._cache.delete(cacheKey)
    // 复用本次补查结果，避免同一跳转探测两次
    await this._collect(last.sample, last.browserKey, { changed: false }, res)
  }

  /** 该样本是否仍是当前前台窗口（窗口句柄与标题都没变），用于丢弃过期探测结果 */
  _isLiveSample(hwnd, windowTitle) {
    const live = this._last && this._last.sample
    if (!live) return true
    return live.windowId === hwnd && live.title === windowTitle
  }

  /** 探测失败（含进程起不来）一律转为失败回执，避免把异常抛给窗口采样回调 */
  async _safeProbe(hwnd, meta) {
    try {
      return await this.client.probe(hwnd, meta && meta.timeoutMs ? { timeoutMs: meta.timeoutMs } : undefined)
    } catch (e) {
      return { ok: false, reason: 'probe-error', ms: 0, ts: Date.now(), hwnd, error: e && e.message }
    }
  }

  _buildRecord(input) {
    const { sample } = input
    const quality = input.url ? QUALITY.HIGH : input.privateWindow ? QUALITY.MEDIUM : QUALITY.LOW
    const enriched = createSample({
      timestamp: sample.timestamp || Date.now(),
      app: sample.app,
      pid: sample.pid,
      windowId: sample.windowId,
      title: input.pageTitle || sample.title,
      url: input.url,
      filePath: sample.filePath || null,
      projectPath: sample.projectPath || null,
      idleSeconds: sample.idleSeconds,
      state: sample.state,
      source: 'browser-url',
      quality
    })
    const record = {
      ts: Date.now(),
      timestamp: sample.timestamp || Date.now(),
      hwnd: sample.windowId,
      pid: sample.pid,
      app: sample.app,
      browser: input.browserKey,
      windowTitle: input.windowTitle,
      title: input.pageTitle,
      url: input.url,
      domain: input.domain || null,
      scheme: input.scheme || null,
      private: input.privateWindow,
      source: input.source,
      reason: input.reason || null,
      probe: input.probe,
      quality,
      sample: enriched
    }
    // 附加应用上下文（任务07-B）：只加 context 字段，上面所有原始字段保持不变
    record.context = recognizeBrowserRecord(record)
    return record
  }

  /** 挂起前启动的异步探测结果一律丢弃，避免暂停期间产生记录 */
  _emitIfFresh(record, cacheKey, gen) {
    if (this._suspended || gen !== this._generation) {
      this._stats.staleDropped += 1
      return null
    }
    return this._emitRecord(record, cacheKey)
  }

  _emitRecord(record, cacheKey) {
    this._cache.set(cacheKey, { record, at: Date.now() })
    if (this._cache.size > 64) {
      const firstKey = this._cache.keys().next().value
      this._cache.delete(firstKey)
    }
    this._records.push(record)
    if (this._records.length > this.opts.maxRecords) this._records.shift()
    this._stats.records += 1
    this.emit('record', record)
    if (record.url) this.emit('url', record)
    return record
  }
}

module.exports = { BrowserUrlCollector }
