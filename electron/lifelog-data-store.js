'use strict'

// LifeLog 数据持久化（任务09-A）
//
// 职责边界：
//  - 只负责「存」与「查」：把 LifeLog 已有的窗口样本、应用上下文、文件活动写入 inventory.db；
//  - 不新增采集器、不改采集逻辑、不动 UI、不接 AI；
//  - 浏览器访问复用已有 lifelog_browser_visits 表，活动状态复用 lifelog_state_events 表，
//    这里不重复存储 URL / 状态事件，只在需要时用应用层 join 关联。
//
// 存储模型（参考 ActivityWatch 的 bucket/event 思路：事件带起止时间，而不是每次采样一行）：
//  1) lifelog_sessions        每次启动一行：会话 ID、开始/结束时间、退出方式、心跳；
//  2) lifelog_window_events   前台窗口区间：真实观测（observed=1），窗口/标题/context/状态变化即结束区间；
//  3) lifelog_context_events  应用上下文推测结果（inferred=1），用 session_id + window_id + ts 关联窗口区间；
//  4) lifelog_file_activities 文件活动 17 字段 + session_id + 可选的 window_id，保留 userLikely 三态。
//
// 关键口径：
//  - 区间结束时间一律取「最后一次实际采样时间（last_seen_at）」，绝不延伸到锁屏/休眠/退出之后；
//  - 相邻采样间隔超过 sampleGapMs（默认 6000ms）时，即使窗口/标题没变也切段，断档不归入任何区间；
//  - 异常退出后由下一次启动收尾：结束时间取最后一条观测记录，不会把最后窗口算到下次启动；
//  - 文件活动的窗口关联只在「事件时间落在当前观测窗口区间内且应用一致」时写入，其余为 null，不伪造；
//  - 写入全部走内存队列 + 定时事务批量落库，采集侧调用不碰磁盘；队列有界，溢出丢弃会计数记录。
//
// 旧表关联（不重复存储）：
//  lifelog_browser_visits / lifelog_state_events 没有 session_id 列，也不在本模块写入。
//  它们与本次会话的归属关系 = 时间区间归属：
//    b.ts >= s.started_at AND b.ts < COALESCE(s.ended_at, 该会话最大观测时间)
//  需要定位到具体窗口时，再用 hwnd = lifelog_window_events.window_id 且 ts 落在该区间内关联。
//  示例：
//    SELECT s.session_id, COUNT(b.id)
//      FROM lifelog_sessions s
//      JOIN lifelog_browser_visits b
//        ON b.ts >= s.started_at AND b.ts < COALESCE(s.ended_at, s.started_at + 1)
//     GROUP BY s.session_id;

const crypto = require('crypto')
const { STATES } = require('../lifelog/activity-sample')

const TABLES = Object.freeze({
  SESSIONS: 'lifelog_sessions',
  WINDOW: 'lifelog_window_events',
  CONTEXT: 'lifelog_context_events',
  FILE: 'lifelog_file_activities'
})

/** 字段长度上限：超长直接截断，避免异常标题把库撑大 */
const LIMITS = {
  app: 128,
  title: 512,
  url: 2048,
  path: 1024,
  name: 255,
  short: 64,
  state: 16,
  quality: 16,
  confidence: 16,
  action: 16
}

/** 默认批量写入参数：2 秒或累计 200 条触发一次事务 */
const DEFAULTS = {
  flushIntervalMs: 2000,
  batchSize: 200,
  maxQueue: 2000,
  // 采样断档阈值：相邻有效采样间隔超过该值时，即使窗口/标题没变也切段（断档不计入时长）
  sampleGapMs: 6000
}

const VALID_STATES = new Set(Object.values(STATES))

function clip(value, max) {
  if (value == null) return null
  const s = String(value)
  if (!s) return null
  return s.length > max ? s.slice(0, max) : s
}

function numOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 生成可排序的会话 ID：20261217T153000-3f9a */
function newSessionId(now = Date.now()) {
  const d = new Date(now)
  const p = (n) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  return `${stamp}-${crypto.randomBytes(2).toString('hex')}`
}

function signature(parts) {
  return parts.map((v) => (v == null ? '' : String(v))).join('\u0001')
}

/** 上下文签名：七个字段任意一个变化都算 context 变化 */
function contextSignature(ctx) {
  if (!ctx || typeof ctx !== 'object') return ''
  return signature([
    ctx.app,
    ctx.category,
    ctx.documentName,
    ctx.projectName,
    ctx.filePath,
    ctx.projectPath,
    ctx.confidence
  ])
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS lifelog_sessions (
    session_id TEXT PRIMARY KEY,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    exit_type TEXT NOT NULL DEFAULT 'running',
    heartbeat_at INTEGER,
    app_version TEXT,
    host TEXT,
    recovered_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_lifelog_sessions_started ON lifelog_sessions(started_at);
  CREATE INDEX IF NOT EXISTS idx_lifelog_sessions_exit ON lifelog_sessions(exit_type);

  CREATE TABLE IF NOT EXISTS lifelog_window_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT NOT NULL UNIQUE,
    session_id TEXT NOT NULL,
    window_id INTEGER,
    app TEXT,
    pid INTEGER,
    title TEXT,
    url TEXT,
    file_path TEXT,
    project_path TEXT,
    state TEXT,
    source TEXT,
    quality TEXT,
    started_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    ended_at INTEGER,
    duration_ms INTEGER,
    end_reason TEXT,
    observed INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_lifelog_window_session_time ON lifelog_window_events(session_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_lifelog_window_started ON lifelog_window_events(started_at);
  CREATE INDEX IF NOT EXISTS idx_lifelog_window_app ON lifelog_window_events(app);
  CREATE INDEX IF NOT EXISTS idx_lifelog_window_hwnd ON lifelog_window_events(window_id);

  CREATE TABLE IF NOT EXISTS lifelog_context_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    window_id INTEGER,
    ts INTEGER NOT NULL,
    app TEXT,
    category TEXT,
    document_name TEXT,
    project_name TEXT,
    file_path TEXT,
    project_path TEXT,
    confidence TEXT,
    inferred INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_lifelog_context_session_ts ON lifelog_context_events(session_id, ts);
  CREATE INDEX IF NOT EXISTS idx_lifelog_context_project ON lifelog_context_events(project_name);

  CREATE TABLE IF NOT EXISTS lifelog_file_activities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    window_id INTEGER,
    ts INTEGER NOT NULL,
    updated_at INTEGER,
    action TEXT,
    file_path TEXT,
    relative_path TEXT,
    file_name TEXT,
    ext TEXT,
    project_root TEXT,
    project_name TEXT,
    git_branch TEXT,
    git_dirty INTEGER,
    app TEXT,
    app_category TEXT,
    user_likely INTEGER,
    confidence TEXT,
    reason TEXT,
    event_count INTEGER,
    inferred INTEGER NOT NULL DEFAULT 1,
    observed INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_lifelog_file_session_ts ON lifelog_file_activities(session_id, ts);
  CREATE INDEX IF NOT EXISTS idx_lifelog_file_ts ON lifelog_file_activities(ts);
  CREATE INDEX IF NOT EXISTS idx_lifelog_file_project ON lifelog_file_activities(project_name);
  CREATE INDEX IF NOT EXISTS idx_lifelog_file_user ON lifelog_file_activities(user_likely);
`

class LifeLogDataStore {
  /**
   * @param {object} options
   * @param {Function} options.getDb 返回 better-sqlite3 句柄（主库由 electron/main.js 提供）
   * @param {object} [options.logger]
   * @param {string} [options.sessionId] 指定会话 ID（测试用）
   * @param {number} [options.startedAt]
   * @param {Function} [options.now] 注入时钟（测试用）
   * @param {number} [options.flushIntervalMs]
   * @param {number} [options.batchSize]
   * @param {number} [options.maxQueue]
   * @param {number} [options.sampleGapMs] 采样断档阈值（默认 6000ms，可配置）
   */
  constructor(options = {}) {
    this.getDb = options.getDb || null
    this.logger = options.logger || console
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()

    const startedAt = Number.isFinite(options.startedAt) ? Number(options.startedAt) : this.now()
    this._sessionId = options.sessionId || newSessionId(startedAt)
    this._sessionStartedAt = startedAt
    this._appVersion = options.appVersion || null
    this._host = options.host || null

    this.flushIntervalMs = Math.max(100, Number(options.flushIntervalMs) || DEFAULTS.flushIntervalMs)
    this.batchSize = Math.max(1, Number(options.batchSize) || DEFAULTS.batchSize)
    this.maxQueue = Math.max(1, Number(options.maxQueue) || DEFAULTS.maxQueue)
    this.sampleGapMs = Math.max(1000, Number(options.sampleGapMs) || DEFAULTS.sampleGapMs)

    this._ready = new WeakSet() // db 句柄 -> 建表/恢复已完成
    this._statements = new WeakMap() // db 句柄 -> 预编译语句
    this._queue = [] // 待落库操作（有界）
    this._timer = null
    this._closed = false
    this._seq = 0
    this._open = null // 当前未结束的窗口区间（仅在内存）
    this._lastContextSig = ''
    this._heartbeatAt = startedAt
    this._persistedHeartbeat = 0
    this._stats = {
      written: 0,
      flushes: 0,
      dropped: 0,
      errors: 0,
      retries: 0,
      recoveredSessions: 0,
      lastError: null,
      lastFlushAt: null,
      lastWriteAt: null,
      closedAt: null
    }
  }

  get sessionId() {
    return this._sessionId
  }

  /** 建表 + 收尾上次会话 + 登记本次会话 + 启动定时批量写入 */
  start() {
    const db = this._db()
    if (db) {
      try {
        this._ensureSchema(db)
      } catch (e) {
        this._recordError(e)
      }
    }
    this._schedule()
    return this.stats()
  }

  /**
   * 记录一次窗口采样。只更新内存并排队，不直接写磁盘。
   * 窗口、标题、context、活动状态任一变化都会结束当前区间并开新区间；
   * 相邻采样间隔超过 sampleGapMs（默认 6000ms）时，即使窗口/标题相同也切段，
   * 断档时间留在两段之间，既不延长旧区间，也不计入任何活动状态。
   */
  recordSample(sample) {
    if (!sample || typeof sample !== 'object') return { ok: false, reason: 'empty' }
    if (this._closed) return { ok: false, reason: 'closed' }
    const ts = numOrNull(sample.timestamp) == null ? this.now() : Number(sample.timestamp)
    const state = VALID_STATES.has(sample.state) ? sample.state : STATES.UNKNOWN
    const ctx = sample.context && typeof sample.context === 'object' ? sample.context : null
    const ctxSig = contextSignature(ctx)
    const winSig = signature([sample.windowId, sample.app, sample.pid, sample.title])

    this._heartbeatAt = Math.max(this._heartbeatAt, ts)
    this._ensureSchemaSafe()

    const open = this._open
    if (open) {
      if (ts - open.lastSeenAt > this.sampleGapMs) {
        // 采样断档：旧区间结束于最后一次观测，断档时间不归入任何一段
        this._closeOpen('sample-gap')
      } else if (open.state !== state) {
        // 活动状态变化：先按最后一次实际观测收尾，不把新状态的时间算进旧状态
        this._closeOpen(`state:${state}`)
      } else if (open.winSig !== winSig) {
        const reason = open.title !== (sample.title == null ? null : String(sample.title))
          ? 'title-change'
          : 'window-switch'
        this._closeOpen(reason)
      } else if (open.ctxSig !== ctxSig) {
        this._closeOpen('context-change')
      }
    }

    if (!this._open) {
      this._openInterval(sample, ts, state, winSig, ctxSig, ctx)
    } else if (ts > this._open.lastSeenAt) {
      // 同一窗口持续采样 = 心跳：只延长有效观测时间，不新增行
      this._open.lastSeenAt = ts
    }
    this._schedule()
    return { ok: true, sessionId: this._sessionId, state, windowId: sample.windowId == null ? null : sample.windowId }
  }

  /**
   * 记录一次活动状态变化（来自 IdleProvider）。
   * 要求：锁屏/休眠/暂停等状态变化立即结束当前窗口区间，之后的空档不计入使用时长。
   */
  recordStateChange(state) {
    if (this._closed) return { ok: false, reason: 'closed' }
    if (!VALID_STATES.has(state)) return { ok: false, reason: 'invalid-state' }
    this._ensureSchemaSafe()
    if (this._open) this._closeOpen(`state:${state}`)
    this._schedule()
    return { ok: true, state, closed: true }
  }

  /**
   * 记录一条文件活动。保留 userLikely 三态与置信度；
   * window_id 只在「事件时间落在当前观测窗口内且应用一致」时写入，否则为 null（不伪造关联）。
   */
  recordFileActivity(act) {
    if (!act || typeof act !== 'object') return { ok: false, reason: 'empty' }
    if (this._closed) return { ok: false, reason: 'closed' }
    this._ensureSchemaSafe()
    const ts = numOrNull(act.ts) == null ? this.now() : Number(act.ts)
    const updatedAt = numOrNull(act.updatedAt) == null ? ts : Number(act.updatedAt)
    const open = this._open
    const app = act.app == null ? null : String(act.app)
    const linked = Boolean(
      open &&
      app &&
      open.app === app &&
      updatedAt >= open.startedAt &&
      updatedAt <= Math.max(open.lastSeenAt, this.now())
    )
    this._heartbeatAt = Math.max(this._heartbeatAt, ts)
    this._enqueue({
      t: 'fileInsert',
      row: {
        sessionId: this._sessionId,
        windowId: linked ? open.windowId : null,
        ts,
        updatedAt,
        action: clip(act.action, LIMITS.action),
        filePath: clip(act.filePath, LIMITS.path),
        relativePath: clip(act.relativePath, LIMITS.path),
        fileName: clip(act.fileName, LIMITS.name),
        ext: clip(act.ext, LIMITS.short),
        projectRoot: clip(act.projectRoot, LIMITS.path),
        projectName: clip(act.projectName, LIMITS.name),
        gitBranch: clip(act.gitBranch, LIMITS.name),
        gitDirty: typeof act.gitDirty === 'boolean' ? (act.gitDirty ? 1 : 0) : null,
        app: clip(app, LIMITS.app),
        appCategory: clip(act.appCategory, LIMITS.short),
        userLikely: typeof act.userLikely === 'boolean' ? (act.userLikely ? 1 : 0) : null,
        confidence: clip(act.confidence, LIMITS.confidence),
        reason: clip(act.reason, LIMITS.short),
        eventCount: numOrNull(act.eventCount) == null ? null : Math.round(Number(act.eventCount)),
        createdAt: this.now()
      }
    })
    return { ok: true, sessionId: this._sessionId, windowId: linked ? open.windowId : null }
  }

  // ---------- 批量写入 ----------

  /**
   * 冲刷队列。整个过程包在一个事务里：
   *  - 事务失败：操作原样留在队列里等待下次重试，只累计错误次数；
   *  - 队列超过上限：丢弃最旧操作并计入 dropped（明确记录丢失，不假装已保存）。
   */
  flush() {
    const db = this._db()
    if (!db) {
      this._stats.errors += 1
      this._stats.lastError = 'no-db'
      return { ok: false, reason: 'no-db', written: 0, pending: this._queue.length, dropped: this._stats.dropped }
    }
    let ready = true
    try {
      this._ensureSchema(db)
    } catch (e) {
      ready = false
      this._recordError(e)
    }
    if (!ready) {
      this._trimQueue()
      return { ok: false, reason: 'schema-error', written: 0, pending: this._queue.length, dropped: this._stats.dropped }
    }

    // 未结束的窗口区间也要把「有效观测时间」落库，崩溃后才知道用户看到哪一刻
    this._queueOpenWindowUpdate()

    const ops = this._queue.slice()
    const hasData = ops.length > 0
    const heartbeat = this._heartbeatAt > this._persistedHeartbeat
    if (!hasData && !heartbeat) {
      return { ok: true, written: 0, pending: 0, dropped: this._stats.dropped }
    }

    let written = 0
    try {
      const stmts = this._statementsFor(db)
      const heartbeatTs = this._heartbeatAt
      const tx = db.transaction(() => {
        for (const op of ops) this._applyOp(stmts, op)
        if (heartbeat) stmts.sessionHeartbeat.run(heartbeatTs, this._sessionId)
      })
      tx()
      written = ops.length
      if (hasData) this._queue.splice(0, ops.length)
      if (heartbeat) this._persistedHeartbeat = heartbeatTs
      this._stats.written += written
      this._stats.flushes += 1
      this._stats.lastFlushAt = this.now()
      if (written > 0) this._stats.lastWriteAt = this.now()
      this._stats.lastError = null
      return { ok: true, written, pending: this._queue.length, dropped: this._stats.dropped }
    } catch (e) {
      this._recordError(e)
      this._stats.retries += 1
      this._trimQueue()
      this.logger.warn?.('[lifelog-data] 批量写库失败（保留队列稍后重试）:', this._stats.lastError)
      return { ok: false, reason: 'db-error', written: 0, pending: this._queue.length, dropped: this._stats.dropped }
    }
  }

  /**
   * 正常退出：结束当前窗口区间 → 冲刷队列 → 登记退出时间。
   * 窗口区间结束时间取最后一次实际观测，退出后的空档不会计入使用时长。
   */
  close(reason = 'app-quit') {
    if (this._closed) return { ok: true, already: true, ...this.stats() }
    if (this._timer) {
      clearTimeout(this._timer)
      this._timer = null
    }
    // 先结束当前区间并入队（关闭标记必须放在后面，否则收尾更新会被当成关闭后的写入丢掉）
    if (this._open) this._closeOpen('shutdown')
    this._closed = true
    if (this._timer) {
      clearTimeout(this._timer)
      this._timer = null
    }
    const now = this.now()
    this._heartbeatAt = Math.max(this._heartbeatAt, now)

    const flushRes = this.flush()

    let ended = false
    const db = this._db()
    if (db) {
      // app-quit = 用户正常退出；其余原因原样记录，便于排查（如 crash-test）
      const exitType = reason === 'app-quit' || reason === 'clean-exit' ? 'clean-exit' : reason
      try {
        db.prepare(`
          UPDATE lifelog_sessions
             SET ended_at = ?, exit_type = ?, heartbeat_at = ?
           WHERE session_id = ?
        `).run(now, exitType, now, this._sessionId)
        ended = true
      } catch (e) {
        this._recordError(e)
      }
    }
    this._stats.closedAt = now
    const stats = this.stats()
    if (stats.pending > 0 || stats.dropped > 0) {
      this.logger.warn?.(
        '[lifelog-data] 退出时仍有未落库记录：待写 %d，已丢弃 %d',
        stats.pending,
        stats.dropped
      )
    }
    return { ok: flushRes.ok && ended, sessionId: this._sessionId, flush: flushRes, stats }
  }

  // ---------- 查询（历史数据 / 统计） ----------

  /** 会话列表（按开始时间倒序） */
  sessions(limit = 20) {
    const db = this._db()
    if (!db) return []
    try {
      this._ensureSchema(db)
      return db.prepare(`
        SELECT * FROM lifelog_sessions ORDER BY started_at DESC LIMIT ?
      `).all(Math.max(1, Math.min(500, Number(limit) || 20)))
    } catch (e) {
      this._recordError(e)
      return []
    }
  }

  /** 窗口区间查询：默认按开始时间倒序，可按时段/会话过滤 */
  windowEvents(options = {}) {
    const { from = 0, to = this.now(), sessionId = null, limit = 100, offset = 0 } = options
    const db = this._db()
    if (!db) return []
    try {
      this._ensureSchema(db)
      return db.prepare(`
        SELECT * FROM lifelog_window_events
         WHERE started_at < ?
           AND COALESCE(ended_at, last_seen_at, started_at) >= ?
           AND (? IS NULL OR session_id = ?)
         ORDER BY started_at DESC
         LIMIT ? OFFSET ?
      `).all(to, from, sessionId, sessionId, Math.max(1, Math.min(5000, Number(limit) || 100)), Math.max(0, Number(offset) || 0))
    } catch (e) {
      this._recordError(e)
      return []
    }
  }

  /** 应用上下文事件查询 */
  contextEvents(options = {}) {
    const { from = 0, to = this.now(), sessionId = null, limit = 100, offset = 0 } = options
    const db = this._db()
    if (!db) return []
    try {
      this._ensureSchema(db)
      return db.prepare(`
        SELECT * FROM lifelog_context_events
         WHERE ts >= ? AND ts < ?
           AND (? IS NULL OR session_id = ?)
         ORDER BY ts DESC
         LIMIT ? OFFSET ?
      `).all(from, to, sessionId, sessionId, Math.max(1, Math.min(5000, Number(limit) || 100)), Math.max(0, Number(offset) || 0))
    } catch (e) {
      this._recordError(e)
      return []
    }
  }

  /** 文件活动查询（保留三态结论） */
  fileActivities(options = {}) {
    const { from = 0, to = this.now(), sessionId = null, limit = 100, offset = 0 } = options
    const db = this._db()
    if (!db) return []
    try {
      this._ensureSchema(db)
      return db.prepare(`
        SELECT * FROM lifelog_file_activities
         WHERE ts >= ? AND ts < ?
           AND (? IS NULL OR session_id = ?)
         ORDER BY ts DESC
         LIMIT ? OFFSET ?
      `).all(from, to, sessionId, sessionId, Math.max(1, Math.min(5000, Number(limit) || 100)), Math.max(0, Number(offset) || 0))
    } catch (e) {
      this._recordError(e)
      return []
    }
  }

  /**
   * 按应用聚合时长（跨会话安全）：区间先按会话边界裁剪，再按查询时段裁剪，
   * 因此锁屏/休眠/退出空档、跨会话重叠都不会被计入。
   */
  appUsage(from = 0, to = this.now(), sessionId = null) {
    const db = this._db()
    if (!db) return { from, to, totalMs: 0, activeMs: 0, rows: [] }
    try {
      this._ensureSchema(db)
      const raw = db.prepare(`
        SELECT COALESCE(w.app, '(unknown)') AS app,
               COALESCE(w.state, 'unknown') AS state,
               COUNT(*) AS segments,
               SUM(
                 MAX(0,
                   MIN(COALESCE(w.ended_at, w.last_seen_at, w.started_at), MIN(?, COALESCE(s.ended_at, ?)))
                   - MAX(w.started_at, ?)
                 )
               ) AS duration_ms
          FROM lifelog_window_events w
          JOIN lifelog_sessions s ON s.session_id = w.session_id
         WHERE w.started_at < ?
           AND COALESCE(w.ended_at, w.last_seen_at, w.started_at) > ?
           AND (? IS NULL OR w.session_id = ?)
         GROUP BY app, w.state
         ORDER BY duration_ms DESC
      `).all(to, to, from, to, from, sessionId, sessionId)

      const byApp = new Map()
      let totalMs = 0
      let activeMs = 0
      for (const r of raw) {
        const ms = Math.max(0, Number(r.duration_ms) || 0)
        let item = byApp.get(r.app)
        if (!item) {
          item = { app: r.app, totalMs: 0, activeMs: 0, segments: 0, byState: {} }
          byApp.set(r.app, item)
        }
        item.totalMs += ms
        item.segments += Number(r.segments) || 0
        item.byState[r.state] = (item.byState[r.state] || 0) + ms
        if (r.state === STATES.ACTIVE) item.activeMs += ms
        totalMs += ms
        if (r.state === STATES.ACTIVE) activeMs += ms
      }
      const rows = Array.from(byApp.values()).sort((a, b) => b.totalMs - a.totalMs)
      return { from, to, totalMs, activeMs, rows }
    } catch (e) {
      this._recordError(e)
      return { from, to, totalMs: 0, activeMs: 0, rows: [] }
    }
  }

  /** 文件活动统计：按 userLikely 三态分组，并区分是否有关联窗口 */
  fileActivityStats(from = 0, to = this.now(), sessionId = null) {
    const db = this._db()
    if (!db) return { total: 0, linked: 0, rows: [] }
    try {
      this._ensureSchema(db)
      const rows = db.prepare(`
        SELECT CASE
                 WHEN user_likely IS NULL THEN 'unknown'
                 WHEN user_likely = 1 THEN 'user'
                 ELSE 'background'
               END AS verdict,
               COUNT(*) AS n,
               SUM(COALESCE(event_count, 1)) AS events,
               SUM(CASE WHEN window_id IS NOT NULL THEN 1 ELSE 0 END) AS linked
          FROM lifelog_file_activities
         WHERE ts >= ? AND ts < ?
           AND (? IS NULL OR session_id = ?)
         GROUP BY verdict
         ORDER BY n DESC
      `).all(from, to, sessionId, sessionId)
      const total = rows.reduce((sum, r) => sum + (Number(r.n) || 0), 0)
      const linked = rows.reduce((sum, r) => sum + (Number(r.linked) || 0), 0)
      return { total, linked, rows }
    } catch (e) {
      this._recordError(e)
      return { total: 0, linked: 0, rows: [] }
    }
  }

  /** 单个会话汇总：窗口/context/文件条数 + 各状态时长 */
  sessionSummary(sessionId = this._sessionId) {
    const db = this._db()
    if (!db) return null
    try {
      this._ensureSchema(db)
      const session = db.prepare('SELECT * FROM lifelog_sessions WHERE session_id = ?').get(sessionId)
      if (!session) return null
      const win = db.prepare(`
        SELECT COUNT(*) AS segments,
               MIN(started_at) AS first_ts,
               MAX(COALESCE(ended_at, last_seen_at, started_at)) AS last_ts,
               SUM(MAX(0, COALESCE(ended_at, last_seen_at, started_at) - started_at)) AS total_ms,
               SUM(CASE WHEN state = 'active'
                        THEN MAX(0, COALESCE(ended_at, last_seen_at, started_at) - started_at)
                        ELSE 0 END) AS active_ms
          FROM lifelog_window_events WHERE session_id = ?
      `).get(sessionId)
      const ctxCount = db.prepare('SELECT COUNT(*) AS n FROM lifelog_context_events WHERE session_id = ?').get(sessionId).n
      const fileCount = db.prepare('SELECT COUNT(*) AS n FROM lifelog_file_activities WHERE session_id = ?').get(sessionId).n
      return {
        session,
        windows: {
          segments: Number(win.segments) || 0,
          firstTs: win.first_ts == null ? null : Number(win.first_ts),
          lastTs: win.last_ts == null ? null : Number(win.last_ts),
          totalMs: Number(win.total_ms) || 0,
          activeMs: Number(win.active_ms) || 0
        },
        contexts: Number(ctxCount) || 0,
        files: Number(fileCount) || 0
      }
    } catch (e) {
      this._recordError(e)
      return null
    }
  }

  /**
   * 时间线自检：区间重叠、负时长、未收尾区间、会话重叠。
   * 用于验收与排障，不参与业务判断。
   */
  audit() {
    const db = this._db()
    if (!db) return { ok: false, reason: 'no-db' }
    try {
      this._ensureSchema(db)
      const overlaps = db.prepare(`
        SELECT COUNT(*) AS n FROM lifelog_window_events a
          JOIN lifelog_window_events b
            ON a.session_id = b.session_id AND a.id < b.id
         WHERE b.started_at >= a.started_at
           AND b.started_at < COALESCE(a.ended_at, a.last_seen_at, a.started_at)
      `).get().n
      const negatives = db.prepare(`
        SELECT COUNT(*) AS n FROM lifelog_window_events
         WHERE ended_at IS NOT NULL AND ended_at < started_at
      `).get().n
      const openWindows = db.prepare(`
        SELECT COUNT(*) AS n FROM lifelog_window_events WHERE end_reason IS NULL
      `).get().n
      const sessionOverlaps = db.prepare(`
        SELECT COUNT(*) AS n FROM lifelog_sessions a
          JOIN lifelog_sessions b
            ON a.started_at < b.started_at
         WHERE b.started_at < COALESCE(a.ended_at, a.started_at)
      `).get().n
      return {
        ok: overlaps === 0 && negatives === 0,
        overlaps,
        negatives,
        openWindows,
        sessionOverlaps,
        sessions: db.prepare('SELECT COUNT(*) AS n FROM lifelog_sessions').get().n,
        windows: db.prepare('SELECT COUNT(*) AS n FROM lifelog_window_events').get().n,
        contexts: db.prepare('SELECT COUNT(*) AS n FROM lifelog_context_events').get().n,
        files: db.prepare('SELECT COUNT(*) AS n FROM lifelog_file_activities').get().n
      }
    } catch (e) {
      this._recordError(e)
      return { ok: false, reason: 'db-error', error: this._stats.lastError }
    }
  }

  stats() {
    return {
      ...this._stats,
      sessionId: this._sessionId,
      startedAt: this._sessionStartedAt,
      pending: this._queue.length,
      openWindow: this._open
        ? {
            windowId: this._open.windowId,
            app: this._open.app,
            startedAt: this._open.startedAt,
            lastSeenAt: this._open.lastSeenAt
          }
        : null
    }
  }

  // ---------- 内部：区间 ----------

  _openInterval(sample, ts, state, winSig, ctxSig, ctx) {
    const clientId = `${this._sessionId}:${++this._seq}`
    const open = {
      clientId,
      winSig,
      ctxSig,
      windowId: numOrNull(sample.windowId),
      app: clip(sample.app, LIMITS.app),
      pid: numOrNull(sample.pid),
      title: clip(sample.title, LIMITS.title),
      url: clip(sample.url, LIMITS.url),
      filePath: clip(sample.filePath, LIMITS.path),
      projectPath: clip(sample.projectPath, LIMITS.path),
      state,
      source: clip(sample.source, LIMITS.short),
      quality: clip(sample.quality, LIMITS.quality),
      startedAt: ts,
      lastSeenAt: ts,
      queuedEnd: ts
    }
    this._open = open
    this._enqueue({
      t: 'windowInsert',
      row: { ...open, sessionId: this._sessionId, createdAt: this.now() }
    })
    if (ctx && ctxSig && ctxSig !== this._lastContextSig) {
      this._lastContextSig = ctxSig
      this._enqueue({
        t: 'contextInsert',
        row: {
          sessionId: this._sessionId,
          windowId: open.windowId,
          ts,
          app: clip(ctx.app, LIMITS.app),
          category: clip(ctx.category, LIMITS.short),
          documentName: clip(ctx.documentName, LIMITS.name),
          projectName: clip(ctx.projectName, LIMITS.name),
          filePath: clip(ctx.filePath, LIMITS.path),
          projectPath: clip(ctx.projectPath, LIMITS.path),
          confidence: clip(ctx.confidence, LIMITS.confidence),
          createdAt: this.now()
        }
      })
    }
  }

  /** 结束当前区间：结束时间取最后一次实际观测，绝不延伸到「现在」 */
  _closeOpen(reason) {
    const open = this._open
    if (!open) return
    this._open = null
    const endedAt = Math.max(open.startedAt, open.lastSeenAt)
    this._enqueue({
      t: 'windowUpdate',
      clientId: open.clientId,
      lastSeenAt: open.lastSeenAt,
      endedAt,
      durationMs: Math.max(0, endedAt - open.startedAt),
      endReason: reason
    })
  }

  /** 每个批量周期把未结束区间的有效观测时间写一次，崩溃后才不会丢最后一段 */
  _queueOpenWindowUpdate() {
    const open = this._open
    if (!open) return
    if (open.lastSeenAt <= open.queuedEnd) return
    open.queuedEnd = open.lastSeenAt
    const op = {
      t: 'windowUpdate',
      clientId: open.clientId,
      lastSeenAt: open.lastSeenAt,
      endedAt: open.lastSeenAt,
      durationMs: Math.max(0, open.lastSeenAt - open.startedAt),
      endReason: null
    }
    if (this._queue.length >= this.maxQueue) {
      this._queue.shift()
      this._stats.dropped += 1
    }
    this._queue.push(op)
  }

  // ---------- 内部：队列与落库 ----------

  _enqueue(op) {
    if (this._closed) return
    if (this._queue.length >= this.maxQueue) {
      // 队列已满：先尝试同步冲刷一次；仍满则丢弃最旧操作并计数
      this.flush()
    }
    if (this._queue.length >= this.maxQueue) {
      this._queue.shift()
      this._stats.dropped += 1
      if (this._stats.dropped === 1 || this._stats.dropped % 200 === 0) {
        this.logger.warn?.('[lifelog-data] 写入队列已满，已丢弃最旧记录 %d 条', this._stats.dropped)
      }
    }
    this._queue.push(op)
    this._schedule()
  }

  /** 队列超限时裁剪（保留最新的），丢弃条数会计入 stats.dropped */
  _trimQueue() {
    if (this._queue.length <= this.maxQueue) return
    const drop = this._queue.length - this.maxQueue
    this._queue.splice(0, drop)
    this._stats.dropped += drop
  }

  _schedule() {
    if (this._closed || this._timer) return
    if (this._queue.length === 0 && !this._open) return
    this._timer = setTimeout(() => {
      this._timer = null
      this.flush()
    }, this.flushIntervalMs)
    this._timer.unref?.()
  }

  _applyOp(stmts, op) {
    if (op.t === 'windowInsert') {
      const r = op.row
      stmts.windowInsert.run(
        r.clientId, r.sessionId, r.windowId, r.app, r.pid, r.title, r.url, r.filePath, r.projectPath,
        r.state, r.source, r.quality, r.startedAt, r.lastSeenAt, r.startedAt, 0, null, r.createdAt, r.createdAt
      )
      return
    }
    if (op.t === 'windowUpdate') {
      stmts.windowUpdate.run(op.lastSeenAt, op.endedAt, op.durationMs, op.endReason, this.now(), op.clientId)
      return
    }
    if (op.t === 'contextInsert') {
      const r = op.row
      stmts.contextInsert.run(
        r.sessionId, r.windowId, r.ts, r.app, r.category, r.documentName, r.projectName,
        r.filePath, r.projectPath, r.confidence, r.createdAt
      )
      return
    }
    if (op.t === 'fileInsert') {
      const r = op.row
      stmts.fileInsert.run(
        r.sessionId, r.windowId, r.ts, r.updatedAt, r.action, r.filePath, r.relativePath, r.fileName,
        r.ext, r.projectRoot, r.projectName, r.gitBranch, r.gitDirty, r.app, r.appCategory,
        r.userLikely, r.confidence, r.reason, r.eventCount, r.createdAt
      )
    }
  }

  _statementsFor(db) {
    let stmts = this._statements.get(db)
    if (stmts) return stmts
    stmts = {
      windowInsert: db.prepare(`
        INSERT INTO lifelog_window_events
          (client_id, session_id, window_id, app, pid, title, url, file_path, project_path,
           state, source, quality, started_at, last_seen_at, ended_at, duration_ms, end_reason,
           observed, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `),
      windowUpdate: db.prepare(`
        UPDATE lifelog_window_events
           SET last_seen_at = ?,
               ended_at = ?,
               duration_ms = ?,
               end_reason = COALESCE(?, end_reason),
               updated_at = ?
         WHERE client_id = ?
      `),
      contextInsert: db.prepare(`
        INSERT INTO lifelog_context_events
          (session_id, window_id, ts, app, category, document_name, project_name, file_path, project_path,
           confidence, inferred, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `),
      fileInsert: db.prepare(`
        INSERT INTO lifelog_file_activities
          (session_id, window_id, ts, updated_at, action, file_path, relative_path, file_name, ext,
           project_root, project_name, git_branch, git_dirty, app, app_category,
           user_likely, confidence, reason, event_count, inferred, observed, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)
      `),
      sessionHeartbeat: db.prepare('UPDATE lifelog_sessions SET heartbeat_at = ? WHERE session_id = ?')
    }
    this._statements.set(db, stmts)
    return stmts
  }

  // ---------- 内部：建表与会话恢复 ----------

  _ensureSchemaSafe() {
    const db = this._db()
    if (!db) return
    try {
      this._ensureSchema(db)
    } catch (e) {
      this._recordError(e)
    }
  }

  /**
   * 建表 + 收尾上次未正常关闭的会话。
   * 异常退出的会话：结束时间取该会话最后一条观测记录，绝不延伸到本次启动时间。
   */
  _ensureSchema(db) {
    if (this._ready.has(db)) return
    db.exec(SCHEMA_SQL)
    const now = this.now()
    const insertSession = db.prepare(`
      INSERT OR IGNORE INTO lifelog_sessions
        (session_id, started_at, ended_at, exit_type, heartbeat_at, app_version, host, created_at)
      VALUES (?, ?, NULL, 'running', ?, ?, ?, ?)
    `)
    const recover = db.transaction(() => {
      const closed = db.prepare(`
        UPDATE lifelog_window_events
           SET ended_at = MAX(started_at, COALESCE(ended_at, last_seen_at, started_at)),
               duration_ms = MAX(0, MAX(started_at, COALESCE(ended_at, last_seen_at, started_at)) - started_at),
               end_reason = COALESCE(end_reason, 'unclean-exit'),
               updated_at = ?
         WHERE session_id <> ?
           AND (end_reason IS NULL OR ended_at IS NULL OR duration_ms IS NULL)
      `).run(now, this._sessionId)
      const sessions = db.prepare(`
        UPDATE lifelog_sessions
           SET exit_type = 'unclean-exit',
               ended_at = COALESCE(
                 (SELECT MAX(COALESCE(w.ended_at, w.last_seen_at, w.started_at))
                    FROM lifelog_window_events w
                   WHERE w.session_id = lifelog_sessions.session_id),
                 heartbeat_at,
                 started_at),
               recovered_at = ?
         WHERE exit_type = 'running' AND session_id <> ?
      `).run(now, this._sessionId)
      insertSession.run(this._sessionId, this._sessionStartedAt, this._sessionStartedAt, this._appVersion, this._host, now)
      return { closed: closed.changes, sessions: sessions.changes }
    })
    const res = recover()
    this._ready.add(db)
    if (res.sessions > 0 || res.closed > 0) {
      this._stats.recoveredSessions += res.sessions
      this.logger.warn?.(
        '[lifelog-data] 上次异常退出已收尾：会话 %d 个，未结束区间 %d 条（结束时间取最后观测时间）',
        res.sessions,
        res.closed
      )
    }
  }

  _db() {
    try {
      return typeof this.getDb === 'function' ? this.getDb() : this.getDb
    } catch (e) {
      this._stats.errors += 1
      this._stats.lastError = e && e.message ? e.message : String(e)
      return null
    }
  }

  _recordError(e) {
    this._stats.errors += 1
    this._stats.lastError = e && e.message ? e.message : String(e)
  }
}

module.exports = { LifeLogDataStore, TABLES, ensureTables: db => db.exec(SCHEMA_SQL) }
