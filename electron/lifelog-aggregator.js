'use strict'

// LifeLog 活动聚合与统计（任务09-B）
//
// 参考 ActivityWatch 的事件合并与时间统计方法：
//  - 所有活动先归一化成「带起止时间的区间」（start/end），统计一律先裁剪再求并集（union），
//    绝不做朴素相加，因此重叠、重复写入都不会被重复累计；
//  - AFK 状态（locked/sleep/paused）作为“遮罩”从窗口区间里扣除，对应 aw-watcher-afk 的时间对齐；
//  - 时间线按 key 合并相邻同类区间（对应 aw-webui 的 merge_events_by_keys）；
//  - 浏览器页面时长用「下一条访问记录」作为上一条的终点（browser watcher 的口径）。
//
// 职责边界：
//  - 只读查询已有表，不写库、不改采集器、不改 UI、不接大模型；
//  - 不复用 LifeLogDataStore 的写路径，只依赖 09-A 已落库的结构；
//  - 浏览器/状态事件复用旧表，不重复存储。
//
// 证据分级（每条统计都带 evidence / confidence）：
//  - observed 真实观测：窗口区间、锁屏/休眠/暂停系统事件、文件变化行；
//  - inferred 规则推测：空闲阈值判定、项目归属（上下文识别）、网站停留时长；
//  - unknown  未知信息：没有采样记录的空档、状态表 unknown。

const { STATES } = require('../lifelog/activity-sample')
const { aggregateTasks } = require('../lifelog/tasks')
const { associateVisual } = require('../lifelog/vision/associate')

const EVIDENCE = Object.freeze({
  OBSERVED: 'observed',
  INFERRED: 'inferred',
  UNKNOWN: 'unknown'
})

const EVIDENCE_LABELS = Object.freeze({
  observed: '真实观测',
  inferred: '规则推测',
  unknown: '未知'
})

const STATE_LABELS = Object.freeze({
  active: '活动',
  idle: '空闲',
  locked: '锁屏',
  sleep: '休眠',
  paused: '暂停',
  unknown: '未知状态'
})

/** 离开状态：这些状态的时间必须从窗口使用时长里扣除 */
const AFK_STATES = new Set([STATES.LOCKED, STATES.SLEEP, STATES.PAUSED])

const QUALITY_RANK = Object.freeze({ high: 3, medium: 2, low: 1, unknown: 0 })

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

const DEFAULTS = Object.freeze({
  // 窗口采样间隔（lifelog/collectors/window-collector.js 默认 2000ms）
  sampleIntervalMs: 2000,
  // 与 09-A 的切段阈值保持一致：间隔超过 6000ms 视为采样断档
  maxSampleGapMs: 6000,
  // 时间线合并容差：同类活动之间小于该值的缝视为采样抖动，合并并单独记 gapMs
  mergeGapMs: 5000,
  timelineLimit: 500
})

const TABLES = Object.freeze({
  SESSIONS: 'lifelog_sessions',
  WINDOW: 'lifelog_window_events',
  CONTEXT: 'lifelog_context_events',
  FILE: 'lifelog_file_activities',
  STATE: 'lifelog_state_events',
  BROWSER: 'lifelog_browser_visits'
})

// ---------- 基础工具 ----------

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v)
}

function num(v, fallback = null) {
  return isNum(v) ? v : fallback
}

function clipText(v, max = 80) {
  if (v == null) return null
  const s = String(v)
  if (!s) return null
  return s.length > max ? s.slice(0, max) : s
}

/** 合并区间：排序后把重叠/相接的区间合成一段（用于求并集时长、构造遮罩） */
function mergeIntervals(list) {
  const arr = (list || [])
    .filter((i) => i && i.end > i.start)
    .map((i) => ({ start: i.start, end: i.end }))
    .sort((a, b) => a.start - b.start || a.end - b.end)
  const out = []
  for (const item of arr) {
    const last = out[out.length - 1]
    if (last && item.start <= last.end) {
      if (item.end > last.end) last.end = item.end
    } else {
      out.push({ start: item.start, end: item.end })
    }
  }
  return out
}

/** 并集总时长：先合并再求和，保证重叠部分只算一次 */
function unionMs(list) {
  return mergeIntervals(list).reduce((sum, i) => sum + (i.end - i.start), 0)
}

/** 单段区间减去若干遮罩区间（cuts 需已合并排序），保留原属性 */
function subtractPiece(piece, cuts) {
  const out = []
  let cursor = piece.start
  for (const cut of cuts) {
    if (cut.end <= cursor) continue
    if (cut.start >= piece.end) break
    if (cut.start > cursor) {
      out.push({ ...piece, start: cursor, end: Math.min(cut.start, piece.end) })
    }
    cursor = Math.max(cursor, cut.end)
    if (cursor >= piece.end) break
  }
  if (cursor < piece.end) out.push({ ...piece, start: cursor, end: piece.end })
  return out
}

/** 批量扣除遮罩，返回不重叠的片段（属性原样保留） */
function subtractAll(pieces, cuts) {
  const merged = mergeIntervals(cuts)
  if (!merged.length) return (pieces || []).map((p) => ({ ...p }))
  const out = []
  for (const piece of pieces || []) {
    out.push(...subtractPiece(piece, merged))
  }
  return out
}

/** 求交：pieces 与已合并的 others 相交，保留 piece 的属性 */
function disjointPieces(pieces) {
  let occupied = []
  const out = []
  const sorted = pieces.slice().sort((a, b) => a.start - b.start || a.end - b.end || (a.id || 0) - (b.id || 0))
  for (const piece of sorted) {
    const remaining = subtractAll([piece], occupied)
    out.push(...remaining)
    occupied = mergeIntervals([...occupied, ...remaining])
  }
  return out
}

function intersectPieces(pieces, others) {
  const merged = mergeIntervals(others)
  if (!merged.length) return []
  const out = []
  for (const piece of pieces || []) {
    for (const other of merged) {
      if (other.end <= piece.start) continue
      if (other.start >= piece.end) break
      const start = Math.max(piece.start, other.start)
      const end = Math.min(piece.end, other.end)
      if (end > start) out.push({ ...piece, start, end })
    }
  }
  return out
}

/** 两个普通区间集合的交集（返回已合并区间） */
function intersectUnion(a, b) {
  return mergeIntervals(intersectPieces(a, b))
}

function worstQuality(values) {
  let worst = null
  for (const value of values) {
    if (value == null) continue
    const known = Object.prototype.hasOwnProperty.call(QUALITY_RANK, value) ? value : 'unknown'
    if (worst == null || QUALITY_RANK[known] < QUALITY_RANK[worst]) worst = known
  }
  return worst || 'unknown'
}

function topEntries(map, limit = 2) {
  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, ms]) => ({ name, ms }))
}

// ---------- 时间范围 ----------

function startOfDay(ts) {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function nextDay(ts) {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
}

/** 周一为一周起点 */
function startOfWeek(ts) {
  const d = new Date(ts)
  const offset = (d.getDay() + 6) % 7
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset).getTime()
}

function nextWeek(ts) {
  const d = new Date(startOfWeek(ts))
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7).getTime()
}

function startOfMonth(ts) {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
}

function nextMonth(ts) {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatDate(ts) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function formatClock(ts) {
  const d = new Date(ts)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

function formatDateTime(ts) {
  return `${formatDate(ts)} ${formatClock(ts)}`
}

/** 中文时长：1小时12分 / 12分30秒 / 45秒 */
function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0) / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = Math.floor(total % 60)
  if (h > 0) return m > 0 ? `${h}小时${m}分` : `${h}小时`
  if (m > 0) return s > 0 ? `${m}分${s}秒` : `${m}分`
  return `${s}秒`
}

function formatPercent(part, all) {
  if (!all) return '0%'
  return `${((part / all) * 100).toFixed(1)}%`
}

// ---------- 主类 ----------

class LifeLogAggregator {
  /**
   * @param {object} options
   * @param {Function|object} options.getDb 读取 inventory.db 的 better-sqlite3 句柄
   * @param {object} [options.logger]
   * @param {Function} [options.now] 注入时钟（测试用）
   * @param {object} [options.config] 覆盖 DEFAULTS
   */
  constructor(options = {}) {
    this.getDb = options.getDb || null
    this.logger = options.logger || console
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.config = {
      ...DEFAULTS,
      ...(options.config && typeof options.config === 'object' ? options.config : {})
    }
  }

  // ---------- 对外入口 ----------

  /** 某一天的统计（anchor 为当天任意时刻） */
  daily(anchor = this.now()) {
    const from = startOfDay(anchor)
    const to = nextDay(from)
    return this.aggregate(from, to, { kind: 'day', label: formatDate(from) })
  }

  /** 某一周的统计（周一至周日） */
  weekly(anchor = this.now()) {
    const from = startOfWeek(anchor)
    const to = nextWeek(from)
    return this.aggregate(from, to, {
      kind: 'week',
      label: `${formatDate(from)} ~ ${formatDate(to - 1)}`
    })
  }

  /** 某一月的统计（自然月） */
  monthly(anchor = this.now()) {
    const from = startOfMonth(anchor)
    const to = nextMonth(from)
    return this.aggregate(from, to, {
      kind: 'month',
      label: `${formatDate(from).slice(0, 7)}`
    })
  }

  /** 只取时间线 */
  timeline(from, to) {
    return this.aggregate(from, to, { kind: 'custom', label: `${formatDate(from)}` }).timeline
  }

  /**
   * 通用区间统计。
   * @param {number} from 起点（含）
   * @param {number} to 终点（不含）
   * @param {object} [options] { kind, label }
   */
  aggregate(from, to, options = {}) {
    const kind = options.kind || 'custom'
    const label = options.label || `${formatDate(from)}`
    const warnings = []
    const db = this._db()
    const effectiveTo = Math.min(Number(to), this.now())
    const base = {
      version: 1,
      kind,
      label,
      range: {
        from: Number(from),
        to: Number(to),
        effectiveTo,
        timezone: this._timezone(),
        partial: effectiveTo < Number(to)
      },
      generatedAt: this.now(),
      tables: TABLES,
      warnings
    }

    if (!db) {
      warnings.push('数据库不可用：无法统计')
      return this._emptyReport(base)
    }
    if (!(effectiveTo > from)) {
      warnings.push('统计区间为空或全部在未来：没有可统计数据')
      return this._emptyReport(base)
    }

    const raw = this._load(db, Number(from), effectiveTo, warnings)
    let report = this._compute(raw, Number(from), effectiveTo, base, warnings)
    report = this._manualReport(db,report,Number(from),effectiveTo)

    if (kind === 'week' || kind === 'month') {
      report.byDay = this._byDay(db, Number(from), effectiveTo, warnings)
    }
    return report
  }

  // ---------- 读取（只读 SQL） ----------

  _db() {
    try {
      return typeof this.getDb === 'function' ? this.getDb() : this.getDb
    } catch (e) {
      this.logger.warn?.('[lifelog-agg] 数据库句柄不可用:', e && e.message)
      return null
    }
  }

  _manualReport(db,report,from,to) {
    const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lifelog_manual_activities'").get()
    if(!exists)return report
    const rows=db.prepare('SELECT * FROM lifelog_manual_activities WHERE start_at < ? AND end_at > ? ORDER BY start_at,id').all(to,from)
    return rows.length?require('../lifelog/manual/aggregate').applyManual(report,rows,from,to):report
  }

  _all(db, sql, params, warnings, table) {
    try {
      return db.prepare(sql).all(...params)
    } catch (e) {
      warnings.push(`${table} 读取失败：${e && e.message ? e.message : e}`)
      return []
    }
  }

  _get(db, sql, params, warnings, table) {
    try {
      return db.prepare(sql).get(...params) || null
    } catch (e) {
      warnings.push(`${table} 读取失败：${e && e.message ? e.message : e}`)
      return null
    }
  }

  /**
   * 读取聚合所需的全部原始数据（只读）。
   * 时间边界约定：窗口/状态/上下文/文件/浏览器都按 [from, to) 裁剪。
   */
  _load(db, from, to, warnings) {
    const sessions = this._all(
      db,
      `SELECT session_id, started_at, ended_at, exit_type, heartbeat_at
         FROM ${TABLES.SESSIONS}
        WHERE started_at < ? AND COALESCE(ended_at, heartbeat_at, started_at) > ?
        ORDER BY started_at`,
      [to, from],
      warnings,
      TABLES.SESSIONS
    )

    const windows = this._all(
      db,
      `SELECT id, session_id, window_id, app, pid, title, state, source, quality, observed,
              started_at, last_seen_at, ended_at
         FROM ${TABLES.WINDOW}
        WHERE started_at < ? AND COALESCE(ended_at, last_seen_at, started_at) > ?
        ORDER BY started_at, id`,
      [to, from],
      warnings,
      TABLES.WINDOW
    )

    // 状态事件：先取区间起点之前最近的一条（跨零点/跨天时才知道当时是什么状态），再取范围内全部
    const prevState = this._get(
      db,
      `SELECT id, ts, state, state_since, source FROM ${TABLES.STATE}
        WHERE ts <= ? ORDER BY ts DESC, id DESC LIMIT 1`,
      [from],
      warnings,
      TABLES.STATE
    )
    const stateRows = this._all(
      db,
      `SELECT id, ts, state, state_since, source FROM ${TABLES.STATE}
        WHERE ts > ? AND ts <= ? ORDER BY ts, id`,
      [from, to],
      warnings,
      TABLES.STATE
    )

    // 上下文事件同样补一条「范围内第一条之前最近的一条」，保证区间开头也有归属
    const contexts = this._all(
      db,
      `SELECT id, session_id, ts, app, category, document_name, project_name, file_path, project_path,
              confidence, inferred
         FROM ${TABLES.CONTEXT}
        WHERE (ts >= ? AND ts < ?)
           OR (session_id, ts) IN (
                SELECT session_id, MAX(ts) FROM ${TABLES.CONTEXT} WHERE ts < ? GROUP BY session_id
              )
        ORDER BY ts`,
      [from, to, from],
      warnings,
      TABLES.CONTEXT
    )

    const fileTotals = this._get(
      db,
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(COALESCE(event_count, 1)), 0) AS events,
              COALESCE(SUM(CASE WHEN window_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS linked,
              COALESCE(SUM(CASE WHEN user_likely = 1 THEN 1 ELSE 0 END), 0) AS user_n,
              COALESCE(SUM(CASE WHEN user_likely = 0 THEN 1 ELSE 0 END), 0) AS background_n,
              COALESCE(SUM(CASE WHEN user_likely IS NULL THEN 1 ELSE 0 END), 0) AS unknown_n,
              COALESCE(SUM(CASE WHEN observed = 1 THEN 1 ELSE 0 END), 0) AS observed_n,
              COALESCE(SUM(CASE WHEN inferred = 1 THEN 1 ELSE 0 END), 0) AS inferred_n
         FROM ${TABLES.FILE}
        WHERE ts >= ? AND ts < ?`,
      [from, to],
      warnings,
      TABLES.FILE
    )

    const fileProjects = this._all(
      db,
      `SELECT COALESCE(project_name, '(未识别项目)') AS project,
              COUNT(*) AS total,
              COALESCE(SUM(COALESCE(event_count, 1)), 0) AS events,
              COALESCE(SUM(CASE WHEN user_likely = 1 THEN 1 ELSE 0 END), 0) AS user_n,
              COALESCE(SUM(CASE WHEN user_likely = 0 THEN 1 ELSE 0 END), 0) AS background_n,
              COALESCE(SUM(CASE WHEN user_likely IS NULL THEN 1 ELSE 0 END), 0) AS unknown_n
         FROM ${TABLES.FILE}
        WHERE ts >= ? AND ts < ?
        GROUP BY project
        ORDER BY total DESC`,
      [from, to],
      warnings,
      TABLES.FILE
    )

    const fileActions = this._all(
      db,
      `SELECT COALESCE(action, '(未知)') AS action, COUNT(*) AS total
         FROM ${TABLES.FILE}
        WHERE ts >= ? AND ts < ?
        GROUP BY action ORDER BY total DESC`,
      [from, to],
      warnings,
      TABLES.FILE
    )

    const fileConfidence = this._all(
      db,
      `SELECT COALESCE(confidence, 'unknown') AS confidence, COUNT(*) AS total
         FROM ${TABLES.FILE}
        WHERE ts >= ? AND ts < ?
        GROUP BY confidence ORDER BY total DESC`,
      [from, to],
      warnings,
      TABLES.FILE
    )

    const browserTable = this._get(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [TABLES.BROWSER], warnings, TABLES.BROWSER)
    const sites = browserTable ? this._all(
      db,
      `SELECT id, ts, browser, hwnd, domain, status, private, page_title, url
         FROM ${TABLES.BROWSER}
        WHERE ts >= ? AND ts < ?
        ORDER BY ts, id`,
      [from, to],
      warnings,
      TABLES.BROWSER
    ) : []

    const fileEvents = this._all(db,
      `SELECT id, session_id, window_id, ts, updated_at, action, file_path, relative_path, file_name,
              project_root, project_name, git_branch, git_dirty, app, user_likely, confidence, event_count
         FROM ${TABLES.FILE} WHERE ts >= ? AND ts < ? ORDER BY ts, id`,
      [from, to], warnings, TABLES.FILE)

    const visualTable = this._get(db, "SELECT name FROM sqlite_master WHERE type='table' AND name=?", ['lifelog_visual_observations'], warnings, 'lifelog_visual_observations')
    const visualEvents = visualTable ? this._all(db, `SELECT id, ts, session_id, window_id, mode, result_json FROM lifelog_visual_observations WHERE ts >= ? AND ts < ? AND status='complete' ORDER BY ts`, [from, to], warnings, 'lifelog_visual_observations') : []

    return {
      sessions,
      windows,
      fileEvents,
      visualEvents,
      stateEvents: prevState ? [prevState, ...stateRows] : stateRows,
      contexts,
      fileTotals: fileTotals || {},
      fileProjects,
      fileActions,
      fileConfidence,
      sites
    }
  }

  // ---------- 核心计算 ----------

  _compute(raw, from, to, base, warnings) {
    // 1) 会话边界：异常退出的会话结束时间取最后观测时间，绝不延伸到下次启动
    const sessionLookup = new Map()
    const maxObsBySession = new Map()
    for (const w of raw.windows) {
      const end = num(w.ended_at, num(w.last_seen_at, w.started_at))
      const prev = maxObsBySession.get(w.session_id) || 0
      if (end > prev) maxObsBySession.set(w.session_id, end)
    }
    const sessionList = []
    for (const s of raw.sessions) {
      const maxObs = maxObsBySession.get(s.session_id) || 0
      const endedAt = num(s.ended_at, Math.max(maxObs, num(s.heartbeat_at, 0), s.started_at))
      const start = Math.max(s.started_at, from)
      const end = Math.min(endedAt, to)
      if (end <= start) continue
      const item = {
        sessionId: s.session_id,
        startedAt: s.started_at,
        endedAt,
        exitType: s.exit_type,
        start,
        end
      }
      sessionList.push(item)
      sessionLookup.set(s.session_id, item)
    }
    const sessionUnion = mergeIntervals(sessionList)
    const sessionMs = unionMs(sessionUnion)

    // 2) 窗口区间：裁剪到「查询范围 ∩ 会话范围」
    const segments = []
    for (const w of raw.windows) {
      const session = sessionLookup.get(w.session_id)
      if (!session) continue
      const rawEnd = num(w.ended_at, num(w.last_seen_at, w.started_at))
      const start = Math.max(w.started_at, session.start, from)
      const end = Math.min(rawEnd, session.end, to)
      if (end <= start) continue
      segments.push({
        id: w.id,
        sessionId: w.session_id,
        windowId: num(w.window_id),
        app: w.app || '(未知应用)',
        title: w.title || '',
        state: w.state || STATES.UNKNOWN,
        source: w.source || null,
        quality: w.quality || 'unknown',
        observed: Number(w.observed) !== 0,
        start,
        end,
        rawEnd
      })
    }

    // 3) 状态区间：state_since 起，到下一条 state_since 止
    const stateIntervals = this._buildStateIntervals(raw.stateEvents, from, to)
    const afkByState = {
      locked: mergeIntervals(stateIntervals.filter((i) => i.state === STATES.LOCKED)),
      sleep: mergeIntervals(stateIntervals.filter((i) => i.state === STATES.SLEEP)),
      paused: mergeIntervals(stateIntervals.filter((i) => i.state === STATES.PAUSED))
    }
    const afkUnion = mergeIntervals([...afkByState.locked, ...afkByState.sleep, ...afkByState.paused])
    const afkInSession = intersectUnion(afkUnion, sessionUnion)

    // 4) 窗口片段扣除 AFK：锁屏/休眠/暂停的时间不计入使用时长
    let pieces = segments.map((s) => ({ ...s }))
    pieces = subtractAll(pieces, afkInSession)

    // 5) 项目/分类归属：按会话用上下文区间切分（推测结果，保留置信度）
    pieces = this._attributeContext(pieces, raw.contexts, sessionLookup)

    // State precedence: away, idle, unknown, active; allocate overlapping windows once.
    const stateIdle = intersectUnion(stateIntervals.filter((i) => i.state === STATES.IDLE), sessionUnion)
    const idleWindowPieces = disjointPieces(pieces.filter((p) => p.state === STATES.IDLE))
    const idleStateOnly = subtractAll(stateIdle, [...idleWindowPieces, ...afkInSession])
    const idleUnion = mergeIntervals([...idleWindowPieces, ...idleStateOnly])
    const stateUnknown = subtractAll(intersectUnion(
      stateIntervals.filter((i) => i.state === STATES.UNKNOWN), sessionUnion
    ), [...afkInSession, ...idleUnion])
    const afterIdle = subtractAll(pieces, idleUnion)
    const unknownWindowPieces = disjointPieces([
      ...afterIdle.filter((p) => p.state !== STATES.ACTIVE && p.state !== STATES.IDLE),
      ...intersectPieces(afterIdle.filter((p) => p.state === STATES.ACTIVE), stateUnknown)
    ])
    const activePieces = disjointPieces(subtractAll(
      afterIdle.filter((p) => p.state === STATES.ACTIVE), [...stateUnknown, ...unknownWindowPieces]
    ))
    const activeMs = unionMs(activePieces)
    const idleWindowMs = unionMs(idleWindowPieces)
    const idleStateOnlyMs = unionMs(idleStateOnly)
    const idleMs = unionMs(idleUnion)
    const unknownWindowMs = unionMs(unknownWindowPieces)

    const lockedMs = unionMs(intersectUnion(afkByState.locked, sessionUnion))
    const sleepMs = unionMs(intersectUnion(afkByState.sleep, sessionUnion))
    const pausedMs = unionMs(intersectUnion(afkByState.paused, sessionUnion))
    const afkMs = unionMs(afkInSession)

    const used = mergeIntervals([...activePieces, ...idleUnion, ...unknownWindowPieces, ...afkInSession])
    const unobservedPieces = subtractAll(mergeIntervals(sessionUnion).map((i) => ({ ...i })), used)
    const unobservedMs = unionMs(unobservedPieces)

    const stateUnknownInSession = intersectUnion(
      stateIntervals.filter((i) => i.state === STATES.UNKNOWN),
      sessionUnion
    )
    const stateUnknownMs = unionMs(intersectPieces(stateUnknownInSession, unobservedPieces))

    // 6) 采样中断：只统计同会话内两条窗口记录之间的空档，排除锁屏/空闲遮罩内的空档
    const sampleGaps = this._findSampleGaps(segments, afkInSession, stateIdle, sessionList)

    // 7) 各维度统计
    const apps = this._appStats(activePieces, idleWindowPieces)
    const sites = this._siteStats(raw.sites, activePieces, from, to)
    const projects = this._projectStats(activePieces)
    const categories = this._categoryStats(activePieces)
    const files = this._fileStats(raw)
    const timelineAll = this._buildTimeline({
      activePieces,
      idleWindowPieces,
      idleStateOnly,
      unknownWindowPieces,
      unobservedPieces,
      afkByState,
      afkInSession
    })
    const timeline = timelineAll.slice(0, this.config.timelineLimit)

    // 8) 每个会话的小计（跨会话边界自检用）
    const sessions = sessionList.map((s) => {
      const own = (list) => list.filter((p) => p.sessionId === s.sessionId)
      const interval = [{ start: s.start, end: s.end }]
      return {
        sessionId: s.sessionId,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        exitType: s.exitType,
        durationMs: s.end - s.start,
        activeMs: unionMs(own(activePieces)),
        idleMs: unionMs(intersectUnion(idleUnion, interval)),
        afkMs: unionMs(intersectUnion(afkInSession, interval)),
        unknownWindowMs: unionMs(own(unknownWindowPieces)),
        unobservedMs: unionMs(intersectUnion(unobservedPieces, interval))
      }
    })

    const appSum = apps.reduce((sum, a) => sum + a.activeMs, 0)
    const projectSum = projects.reduce((sum, p) => sum + p.activeMs, 0)
    const identityMs = activeMs + idleMs + unknownWindowMs + afkMs + unobservedMs
    const overlapPairs = this._countOverlaps(segments)

    const report = {
      ...base,
      totals: {
        rangeMs: to - from,
        sessionMs,
        windowMs: activeMs + idleWindowMs + unknownWindowMs,
        activeMs,
        idleMs,
        idleWindowMs,
        idleStateOnlyMs,
        afkMs,
        lockedMs,
        sleepMs,
        pausedMs,
        unknownMs: unknownWindowMs + unobservedMs,
        unknownWindowMs,
        unobservedMs,
        stateUnknownMs,
        coverage: {
          observedRatio: sessionMs ? (activeMs + idleWindowMs + unknownWindowMs) / sessionMs : 0,
          activeRatio: sessionMs ? activeMs / sessionMs : 0
        },
        sampleGaps,
        segments: segments.length,
        spans: sessionList.length
      },
      sessions,
      apps,
      sites,
      projects,
      categories,
      files,
      tasks: associateVisual(aggregateTasks({ pieces: activePieces, files: raw.fileEvents, sites: raw.sites }), raw.visualEvents),
      timeline,
      timelineTruncated: timelineAll.length > timeline.length,
      evidence: this._evidenceMap(),
      checks: {
        // 恒等式：有效 + 空闲 + 未知窗口 + 离开 + 未观测 = 运行时长（并集口径，天然不重复）
        identityOk: Math.abs(identityMs - sessionMs) <= 1,
        identityResidualMs: sessionMs - identityMs,
        appSumMatchesActive: Math.abs(appSum - activeMs) <= 1,
        projectSumMatchesActive: Math.abs(projectSum - activeMs) <= 1,
        siteMsWithinActive: this._siteTotal(sites) <= activeMs,
        timelineSorted: this._isSorted(timeline),
        overlapPairs,
        doubleCountFree: Math.abs(identityMs - sessionMs) <= 1
      }
    }

    if (!report.checks.identityOk) {
      warnings.push(`时间恒等式不成立：差额 ${report.checks.identityResidualMs}ms`)
    }
    if (!report.checks.appSumMatchesActive) {
      warnings.push('应用时长之和不等于有效活动时长（可能存在重叠区间）')
    }
    return report
  }

  /** 状态事件 → 区间（state_since → 下一条 state_since） */
  _buildStateIntervals(events, from, to) {
    const out = []
    for (let i = 0; i < events.length; i += 1) {
      const row = events[i]
      const start = Math.max(num(row.state_since, row.ts), from)
      const next = events[i + 1]
      const end = Math.min(next ? num(next.state_since, next.ts) : to, to)
      if (end <= start) continue
      out.push({ start, end, state: row.state, source: row.source || null })
    }
    return out
  }

  /** 用上下文区间切分窗口片段，写入项目/分类/置信度（推测，不伪造） */
  _attributeContext(pieces, contexts, sessionLookup) {
    const bySession = new Map()
    for (const ctx of contexts) {
      const session = sessionLookup.get(ctx.session_id)
      if (!session) continue
      if (!bySession.has(ctx.session_id)) bySession.set(ctx.session_id, [])
      bySession.get(ctx.session_id).push({
        start: Math.max(num(ctx.ts), session.start),
        contextId: ctx.id,
        filePath: ctx.file_path,
        projectPath: ctx.project_path,
        project: clipText(ctx.project_name, 255),
        category: clipText(ctx.category, 64),
        documentName: clipText(ctx.document_name, 255),
        confidence: clipText(ctx.confidence, 16) || 'unknown',
        inferred: Number(ctx.inferred) !== 0
      })
    }
    for (const list of bySession.values()) {
      list.sort((a, b) => a.start - b.start)
      for (let i = 0; i < list.length; i += 1) {
        list[i].end = i + 1 < list.length ? list[i + 1].start : Infinity
      }
    }

    const out = []
    for (const piece of pieces) {
      const list = bySession.get(piece.sessionId) || []
      let covered = []
      for (const ctx of list) {
        if (ctx.end <= piece.start) continue
        if (ctx.start >= piece.end) break
        const start = Math.max(piece.start, ctx.start)
        const end = Math.min(piece.end, ctx.end)
        if (end <= start) continue
        covered.push({
          ...piece,
          start,
          end,
          project: ctx.project,
          contextId: ctx.contextId,
          filePath: ctx.filePath,
          projectPath: ctx.projectPath,
          category: ctx.category,
          documentName: ctx.documentName,
          projectConfidence: ctx.confidence,
          projectInferred: ctx.inferred
        })
      }
      const uncovered = subtractAll([{ start: piece.start, end: piece.end }], covered)
      for (const gap of uncovered) {
        out.push({
          ...piece,
          start: gap.start,
          end: gap.end,
          project: null,
          category: null,
          documentName: null,
          projectConfidence: 'none',
          projectInferred: false
        })
      }
      out.push(...covered)
    }
    return out
  }

  /** 采样中断：同会话相邻窗口区间之间的空档（不在离开/空闲遮罩内才计入） */
  _findSampleGaps(segments, afkInSession, stateIdle, sessionList) {
    const bySession = new Map()
    for (const seg of segments) {
      if (!bySession.has(seg.sessionId)) bySession.set(seg.sessionId, [])
      bySession.get(seg.sessionId).push(seg)
    }
    let count = 0
    let ms = 0
    const gaps = []
    for (const session of sessionList) {
      const list = (bySession.get(session.sessionId) || []).slice().sort((a, b) => a.start - b.start)
      for (let i = 1; i < list.length; i += 1) {
        const start = list[i - 1].end
        const end = list[i].start
        const gap = end - start
        if (gap <= this.config.maxSampleGapMs) continue
        if (this._covered(start, end, afkInSession) || this._covered(start, end, stateIdle)) continue
        count += 1
        ms += gap
        gaps.push({ sessionId: session.sessionId, start, end, ms: gap })
      }
    }
    return { count, ms, gaps: gaps.slice(0, 20) }
  }

  /** [start,end) 是否被区间集合完全覆盖 */
  _covered(start, end, merged) {
    for (const item of merged) {
      if (item.start <= start && item.end >= end) return true
    }
    return false
  }

  /** 按应用聚合（有效活动为主，空闲单列；区间先按应用求并集，防止重复累计） */
  _appStats(activePieces, idlePieces) {
    const map = new Map()
    const ensure = (app) => {
      if (!map.has(app)) {
        map.set(app, {
          app,
          activeMs: 0,
          idleMs: 0,
          segments: 0,
          sessions: new Set(),
          projectMs: new Map(),
          quality: [],
          titles: new Map()
        })
      }
      return map.get(app)
    }

    const activeByApp = new Map()
    for (const piece of activePieces) {
      if (!activeByApp.has(piece.app)) activeByApp.set(piece.app, [])
      activeByApp.get(piece.app).push(piece)
      const item = ensure(piece.app)
      item.segments += 1
      item.sessions.add(piece.sessionId)
      item.quality.push(piece.quality)
      if (piece.project) {
        item.projectMs.set(piece.project, (item.projectMs.get(piece.project) || 0) + (piece.end - piece.start))
      }
      if (piece.title) {
        item.titles.set(piece.title, (item.titles.get(piece.title) || 0) + (piece.end - piece.start))
      }
    }
    for (const [app, list] of activeByApp) {
      ensure(app).activeMs = unionMs(list)
    }

    const idleByApp = new Map()
    for (const piece of idlePieces) {
      if (!idleByApp.has(piece.app)) idleByApp.set(piece.app, [])
      idleByApp.get(piece.app).push(piece)
    }
    for (const [app, list] of idleByApp) {
      ensure(app).idleMs = unionMs(list)
    }

    const rows = Array.from(map.values())
      .map((item) => ({
        app: item.app,
        activeMs: item.activeMs,
        idleMs: item.idleMs,
        segments: item.segments,
        sessions: item.sessions.size,
        confidence: worstQuality(item.quality),
        evidence: EVIDENCE.OBSERVED,
        projects: topEntries(item.projectMs, 3),
        titles: topEntries(item.titles, 3)
      }))
      .sort((a, b) => b.activeMs - a.activeMs || b.idleMs - a.idleMs)

    const totalActive = rows.reduce((sum, r) => sum + r.activeMs, 0)
    for (const row of rows) row.share = totalActive ? row.activeMs / totalActive : 0
    return rows
  }

  /**
   * 网站访问：访问次数来自浏览器表（点事件）；
   * 停留时长按「下一条同窗口访问」估算，并裁剪到该窗口的有效活动区间内。
   * 该时长属于规则推测（inferred），有窗口关联时置信度 medium，否则 low。
   */
  _siteStats(visits, activePieces, from, to) {
    const all = visits || []
    const excluded = { private: 0, sensitive: 0, other: 0 }
    const ok = []
    for (const v of all) {
      if (Number(v.private) === 1 || v.status === 'private-window') {
        excluded.private += 1
      } else if (v.status === 'sensitive-domain') {
        excluded.sensitive += 1
      } else if (v.status !== 'ok' || !v.domain) {
        excluded.other += 1
      } else {
        ok.push(v)
      }
    }

    // 同一窗口按时间排序；下一条访问（不论是否可记录）都视为上一条页面的结束
    const byHwnd = new Map()
    for (const v of all) {
      const key = v.hwnd == null ? 0 : Number(v.hwnd)
      if (!byHwnd.has(key)) byHwnd.set(key, [])
      byHwnd.get(key).push(v)
    }
    const nextTs = new Map()
    for (const list of byHwnd.values()) {
      list.sort((a, b) => a.ts - b.ts || a.id - b.id)
      for (let i = 0; i < list.length; i += 1) {
        nextTs.set(list[i].id, i + 1 < list.length ? list[i + 1].ts : null)
      }
    }

    const piecesByWindow = new Map()
    for (const piece of activePieces) {
      if (piece.windowId == null) continue
      if (!piecesByWindow.has(piece.windowId)) piecesByWindow.set(piece.windowId, [])
      piecesByWindow.get(piece.windowId).push(piece)
    }

    const domainMap = new Map()
    let linkedVisits = 0
    for (const v of ok) {
      const hwnd = v.hwnd == null ? null : Number(v.hwnd)
      let piece = null
      if (hwnd != null) {
        for (const p of piecesByWindow.get(hwnd) || []) {
          if (v.ts >= p.start && v.ts < p.end) {
            piece = p
            break
          }
        }
      }
      let end = nextTs.get(v.id)
      if (end == null) end = piece ? piece.end : v.ts
      if (piece) end = Math.min(end, piece.end)
      const start = piece ? Math.max(v.ts, piece.start, from) : v.ts
      const duration = Math.max(0, Math.min(end, to) - start)
      if (piece) linkedVisits += 1

      if (!domainMap.has(v.domain)) {
        domainMap.set(v.domain, {
          domain: v.domain,
          visits: 0,
          activeMs: 0,
          linked: 0,
          browsers: new Set(),
          pages: new Map()
        })
      }
      const item = domainMap.get(v.domain)
      item.visits += 1
      item.activeMs += duration
      if (piece) item.linked += 1
      if (v.browser) item.browsers.add(v.browser)
      const title = clipText(v.page_title, 120)
      if (title) item.pages.set(title, (item.pages.get(title) || 0) + duration)
    }

    const rows = Array.from(domainMap.values())
      .map((item) => ({
        domain: item.domain,
        visits: item.visits,
        activeMs: item.activeMs,
        linked: item.linked,
        browsers: Array.from(item.browsers),
        confidence: item.linked > 0 ? 'medium' : 'low',
        evidence: EVIDENCE.INFERRED,
        pages: topEntries(item.pages, 2)
      }))
      .sort((a, b) => b.activeMs - a.activeMs || b.visits - a.visits)

    return {
      visits: ok.length,
      linked: linkedVisits,
      activeMs: rows.reduce((sum, r) => sum + r.activeMs, 0),
      excluded,
      rows
    }
  }

  _siteTotal(sites) {
    return sites && isNum(sites.activeMs) ? sites.activeMs : 0
  }

  /** 项目/分类归属（来自上下文识别，属于规则推测，保留置信度） */
  _projectStats(activePieces) {
    const map = new Map()
    for (const piece of activePieces) {
      const name = piece.project || '(未识别项目)'
      if (!map.has(name)) {
        map.set(name, {
          project: name,
          named: Boolean(piece.project),
          activeMs: 0,
          apps: new Set(),
          categories: new Set(),
          sessions: new Set(),
          confidenceMs: new Map(),
          inferred: piece.projectInferred === true
        })
      }
      const item = map.get(name)
      const ms = piece.end - piece.start
      item.activeMs += ms
      if (piece.project) item.named = true
      item.apps.add(piece.app)
      if (piece.category) item.categories.add(piece.category)
      item.sessions.add(piece.sessionId)
      const conf = piece.project ? piece.projectConfidence || 'unknown' : 'none'
      item.confidenceMs.set(conf, (item.confidenceMs.get(conf) || 0) + ms)
    }
    return Array.from(map.values())
      .map((item) => ({
        project: item.project,
        activeMs: item.activeMs,
        sessions: item.sessions.size,
        apps: Array.from(item.apps),
        categories: Array.from(item.categories),
        confidence: worstConfidence(item.confidenceMs),
        confidenceMix: Object.fromEntries(item.confidenceMs),
        evidence: item.named ? EVIDENCE.INFERRED : EVIDENCE.UNKNOWN
      }))
      .sort((a, b) => b.activeMs - a.activeMs)
  }

  _categoryStats(activePieces) {
    const map = new Map()
    for (const piece of activePieces) {
      const name = piece.category || '(未识别类别)'
      map.set(name, (map.get(name) || 0) + (piece.end - piece.start))
    }
    return Array.from(map.entries())
      .map(([category, activeMs]) => ({
        category,
        activeMs,
        evidence: category === '(未识别类别)' ? EVIDENCE.UNKNOWN : EVIDENCE.INFERRED
      }))
      .sort((a, b) => b.activeMs - a.activeMs)
  }

  /** 文件变化：条数为真实观测，用户/后台结论为规则推测（保留三态与置信度） */
  _fileStats(raw) {
    const t = raw.fileTotals || {}
    const confidence = {}
    for (const row of raw.fileConfidence || []) confidence[row.confidence] = row.total
    return {
      total: Number(t.total) || 0,
      events: Number(t.events) || 0,
      linked: Number(t.linked) || 0,
      observed: Number(t.observed_n) || 0,
      inferred: Number(t.inferred_n) || 0,
      byVerdict: {
        user: Number(t.user_n) || 0,
        background: Number(t.background_n) || 0,
        unknown: Number(t.unknown_n) || 0
      },
      confidence,
      byProject: (raw.fileProjects || []).map((r) => ({
        project: r.project,
        total: r.total,
        events: r.events,
        user: r.user_n,
        background: r.background_n,
        unknown: r.unknown_n
      })),
      byAction: (raw.fileActions || []).map((r) => ({ action: r.action, total: r.total })),
      evidence: EVIDENCE.OBSERVED,
      attributionEvidence: EVIDENCE.INFERRED
    }
  }

  /**
   * 工作时间线：按时间排序的块；连续同 key（同应用/同状态）且缝隙小于容差时合并。
   * 未观测块只在超过合并容差时单独出现，避免碎片化。
   */
  _buildTimeline(parts) {
    const entries = []
    const push = (piece, key, kind, label, evidence, confidence) => {
      entries.push({
        key,
        kind,
        label,
        app: piece.app || null,
        start: piece.start,
        end: piece.end,
        project: piece.project || null,
        title: piece.title || null,
        evidence,
        confidence
      })
    }

    for (const piece of parts.activePieces) {
      push(
        piece,
        `active:${piece.app || ''}`,
        'active',
        piece.app || '(未知应用)',
        EVIDENCE.OBSERVED,
        piece.quality
      )
    }
    for (const piece of parts.idleWindowPieces) {
      push(
        piece,
        `idle:${piece.app || ''}`,
        'idle',
        `空闲 · ${piece.app || '无窗口'}`,
        EVIDENCE.OBSERVED,
        piece.quality
      )
    }
    for (const piece of parts.idleStateOnly) {
      push(
        { ...piece, app: null, project: null, title: null },
        'idle:state',
        'idle',
        '空闲（无窗口记录）',
        EVIDENCE.INFERRED,
        'medium'
      )
    }
    for (const piece of parts.unknownWindowPieces) {
      push(
        piece,
        `unknown:${piece.app || ''}`,
        'unknown',
        `未知状态 · ${piece.app || '无窗口'}`,
        EVIDENCE.UNKNOWN,
        'unknown'
      )
    }
    for (const state of [STATES.LOCKED, STATES.SLEEP, STATES.PAUSED]) {
      for (const interval of parts.afkByState[state] || []) {
        const clipped = intersectPieces([{ ...interval, app: null, project: null, title: null }], parts.afkInSession)
        for (const piece of clipped) {
          push(piece, state, 'afk', STATE_LABELS[state], EVIDENCE.OBSERVED, 'high')
        }
      }
    }
    for (const piece of parts.unobservedPieces) {
      if (piece.end - piece.start <= this.config.mergeGapMs) continue
      push(
        { ...piece, app: null, project: null, title: null },
        'unobserved',
        'unobserved',
        '未观测（无采样记录）',
        EVIDENCE.UNKNOWN,
        'unknown'
      )
    }

    entries.sort((a, b) => a.start - b.start || a.end - b.end)
    const blocks = []
    for (const entry of entries) {
      const last = blocks[blocks.length - 1]
      const gap = last ? entry.start - last.end : Infinity
      if (last && last.key === entry.key && gap >= 0 && gap <= this.config.mergeGapMs) {
        last.end = Math.max(last.end, entry.end)
        last.observedMs += entry.end - entry.start
        last.gapMs += gap
        last.segments += 1
        last.confidence = worstQuality([last.confidence, entry.confidence])
        if (entry.project) {
          last.projectMs.set(entry.project, (last.projectMs.get(entry.project) || 0) + (entry.end - entry.start))
        }
        if (entry.title) {
          last.titleMs.set(entry.title, (last.titleMs.get(entry.title) || 0) + (entry.end - entry.start))
        }
        continue
      }
      const projectMs = new Map()
      const titleMs = new Map()
      if (entry.project) projectMs.set(entry.project, entry.end - entry.start)
      if (entry.title) titleMs.set(entry.title, entry.end - entry.start)
      blocks.push({
        start: entry.start,
        end: entry.end,
        key: entry.key,
        kind: entry.kind,
        label: entry.label,
        app: entry.app,
        evidence: entry.evidence,
        confidence: entry.confidence,
        observedMs: entry.end - entry.start,
        gapMs: 0,
        segments: 1,
        projectMs,
        titleMs
      })
    }

    return blocks.map((b) => ({
      start: b.start,
      end: b.end,
      startAt: formatClock(b.start),
      endAt: formatClock(b.end),
      spanMs: b.end - b.start,
      observedMs: b.observedMs,
      gapMs: b.gapMs,
      kind: b.kind,
      label: b.label,
      app: b.app,
      evidence: b.evidence,
      confidence: b.confidence,
      segments: b.segments,
      projects: topEntries(b.projectMs, 2),
      titles: topEntries(b.titleMs, 2)
    }))
  }

  /** 原始窗口区间里是否存在重叠（自检，不影响统计口径） */
  _countOverlaps(segments) {
    const bySession = new Map()
    for (const seg of segments) {
      if (!bySession.has(seg.sessionId)) bySession.set(seg.sessionId, [])
      bySession.get(seg.sessionId).push(seg)
    }
    let pairs = 0
    for (const list of bySession.values()) {
      list.sort((a, b) => a.start - b.start)
      for (let i = 1; i < list.length; i += 1) {
        if (list[i].start < list[i - 1].end) pairs += 1
      }
    }
    return pairs
  }

  _isSorted(timeline) {
    for (let i = 1; i < timeline.length; i += 1) {
      if (timeline[i].start < timeline[i - 1].end) return false
    }
    return true
  }

  _evidenceMap() {
    return {
      windowDurations: EVIDENCE.OBSERVED,
      afkDurations: EVIDENCE.OBSERVED,
      idleDurations: EVIDENCE.INFERRED,
      appUsage: EVIDENCE.OBSERVED,
      siteUsage: EVIDENCE.INFERRED,
      projectUsage: EVIDENCE.INFERRED,
      fileChanges: EVIDENCE.OBSERVED,
      fileAttribution: EVIDENCE.INFERRED,
      unobserved: EVIDENCE.UNKNOWN,
      labels: EVIDENCE_LABELS
    }
  }

  /** 周/月补充：按本地自然日拆分（只列有数据的日期） */
  _byDay(db, from, to, warnings) {
    const days = []
    let cursor = startOfDay(from)
    let guard = 0
    while (cursor < to && guard < 370) {
      guard += 1
      const dayFrom = Math.max(cursor, from)
      const dayTo = Math.min(nextDay(cursor), to)
      cursor = nextDay(cursor)
      if (dayTo <= dayFrom) continue
      let report
      try {
        const raw = this._load(db, dayFrom, dayTo, [])
        report = this._compute(raw, dayFrom, dayTo, {
          version: 1,
          kind: 'day',
          label: formatDate(dayFrom),
          range: { from: dayFrom, to: dayTo, effectiveTo: dayTo, timezone: this._timezone(), partial: false },
          generatedAt: this.now(),
          tables: TABLES,
          warnings: []
        }, [])
        report = this._manualReport(db,report,dayFrom,dayTo)
      } catch (e) {
        warnings.push(`${formatDate(dayFrom)} 拆分失败：${e && e.message ? e.message : e}`)
        continue
      }
      if (!report.totals.sessionMs && !report.totals.manualActiveMs && !report.files.total && !report.sites.visits) continue
      days.push({
        date: formatDate(dayFrom),
        sessionMs: report.totals.sessionMs,
        activeMs: report.totals.combinedActiveMs ?? report.totals.activeMs,
        idleMs: report.totals.idleMs,
        afkMs: report.totals.afkMs,
        unobservedMs: report.totals.unobservedMs,
        files: report.files.total,
        visits: report.sites.visits
      })
    }
    return days
  }

  _timezone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'
    } catch (e) {
      return 'local'
    }
  }

  _emptyReport(base) {
    return {
      ...base,
      totals: {
        rangeMs: Math.max(0, base.range.to - base.range.from),
        sessionMs: 0,
        windowMs: 0,
        activeMs: 0,
        idleMs: 0,
        idleWindowMs: 0,
        idleStateOnlyMs: 0,
        afkMs: 0,
        lockedMs: 0,
        sleepMs: 0,
        pausedMs: 0,
        unknownMs: 0,
        unknownWindowMs: 0,
        unobservedMs: 0,
        stateUnknownMs: 0,
        coverage: { observedRatio: 0, activeRatio: 0 },
        sampleGaps: { count: 0, ms: 0, gaps: [] },
        segments: 0,
        spans: 0
      },
      sessions: [],
      apps: [],
      sites: { visits: 0, linked: 0, activeMs: 0, excluded: { private: 0, sensitive: 0, other: 0 }, rows: [] },
      projects: [],
      categories: [],
      files: {
        total: 0,
        events: 0,
        linked: 0,
        observed: 0,
        inferred: 0,
        byVerdict: { user: 0, background: 0, unknown: 0 },
        confidence: {},
        byProject: [],
        byAction: [],
        evidence: EVIDENCE.OBSERVED,
        attributionEvidence: EVIDENCE.INFERRED
      },
      tasks: [],
      timeline: [],
      timelineTruncated: false,
      evidence: this._evidenceMap(),
      checks: {
        identityOk: true,
        identityResidualMs: 0,
        appSumMatchesActive: true,
        projectSumMatchesActive: true,
        siteMsWithinActive: true,
        timelineSorted: true,
        overlapPairs: 0,
        doubleCountFree: true
      }
    }
  }

  // ---------- 可读文本 ----------

  /** 把报告格式化成中文可读文本（同一份数据，便于人工核对） */
  formatText(report) {
    if (!report) return ''
    const t = report.totals
    const lines = []
    const title = { day: '日', week: '周', month: '月' }[report.kind] || '区间'
    lines.push(`=== LifeLog 活动统计（${title}）${report.label} ===`)
    lines.push(`统计时段：${formatDateTime(report.range.from)} – ${formatDateTime(report.range.to)}`)
    if (report.range.partial) {
      lines.push(`数据截止：${formatDateTime(report.range.effectiveTo)}（该时段尚未结束，按已发生数据统计）`)
    }
    lines.push('')
    lines.push('【总览】')
    lines.push(`  软件运行      ${formatDuration(t.sessionMs)}`)
    lines.push(`  有效活动      ${formatDuration(t.activeMs)}（占运行 ${formatPercent(t.activeMs, t.sessionMs)}）`)
    lines.push(`  空闲          ${formatDuration(t.idleMs)}`)
    lines.push(`  离开          ${formatDuration(t.afkMs)}（锁屏 ${formatDuration(t.lockedMs)} / 休眠 ${formatDuration(t.sleepMs)} / 暂停 ${formatDuration(t.pausedMs)}）`)
    lines.push(`  未观测/未知   ${formatDuration(t.unobservedMs + t.unknownWindowMs)}`)
    lines.push(`  观测覆盖      ${formatPercent(t.windowMs, t.sessionMs)}；其中有效活动 ${formatDuration(t.activeMs)}`)
    lines.push(`  采样中断      ${t.sampleGaps.count} 次，共 ${formatDuration(t.sampleGaps.ms)}（已排除，不计入使用时长）`)

    if (report.sessions.length) {
      lines.push('')
      lines.push('【会话边界】')
      for (const s of report.sessions) {
        lines.push(
          `  ${formatClock(s.startedAt)}–${formatClock(s.endedAt)}  ${s.exitType}  运行 ${formatDuration(s.durationMs)} / 活动 ${formatDuration(s.activeMs)} / 空闲 ${formatDuration(s.idleMs)} / 离开 ${formatDuration(s.afkMs)} / 未观测 ${formatDuration(s.unobservedMs)}`
        )
      }
    }

    lines.push('')
    lines.push('【应用使用】（有效活动，真实观测）')
    if (!report.apps.length) lines.push('  （无数据）')
    for (const app of report.apps) {
      const proj = app.projects.length ? app.projects.map((p) => p.name).join('、') : '-'
      lines.push(
        `  ${padCell(app.app, 16)}${padCell(formatDuration(app.activeMs), 10)}${padCell(formatPercent(app.share, 1), 8)}${app.segments} 段  项目：${proj}  [${app.confidence}]`
      )
    }

    lines.push('')
    lines.push('【网站访问】（停留时长为规则推测：以下一条访问为终点）')
    if (!report.sites.rows.length) lines.push('  （无可记录的访问）')
    for (const site of report.sites.rows) {
      lines.push(
        `  ${padCell(site.domain, 28)}${site.visits} 次  ${padCell(formatDuration(site.activeMs), 10)}置信度 ${site.confidence}${site.linked ? '' : '（无窗口关联，仅计次数）'}`
      )
    }
    if (report.sites.excluded.private || report.sites.excluded.sensitive) {
      lines.push(`  已排除：隐私窗口 ${report.sites.excluded.private} 次，敏感域名 ${report.sites.excluded.sensitive} 次`)
    }

    lines.push('')
    lines.push('【项目活动】（来自上下文识别，规则推测，保留置信度）')
    if (!report.projects.length) lines.push('  （无数据）')
    for (const project of report.projects) {
      lines.push(
        `  ${padCell(project.project, 16)}${padCell(formatDuration(project.activeMs), 10)}置信度 ${project.confidence}  应用：${project.apps.join('、') || '-'}`
      )
    }

    lines.push('')
    lines.push('【文件变化】')
    lines.push(
      `  真实观测 ${report.files.total} 条（合并事件 ${report.files.events} 次，有窗口关联 ${report.files.linked} 条）`
    )
    lines.push(
      `  操作推测：用户操作 ${report.files.byVerdict.user} / 后台写入 ${report.files.byVerdict.background} / 无法判断 ${report.files.byVerdict.unknown}（规则推测，保留三态）`
    )
    if (report.files.byProject.length) {
      lines.push(`  按项目：${report.files.byProject.map((p) => `${p.project} ${p.total}`).join(' / ')}`)
    }

    lines.push('')
    lines.push(`【工作时间线】共 ${report.timeline.length} 段${report.timelineTruncated ? '（已截断）' : ''}`)
    for (const block of report.timeline) {
      const proj = block.projects.length ? `  项目 ${block.projects.map((p) => p.name).join('、')}` : ''
      const tag = block.kind === 'active'
        ? `活动/${block.confidence}`
        : block.kind === 'afk'
          ? '离开/系统事件'
          : block.kind === 'idle'
            ? `空闲/${block.evidence === EVIDENCE.OBSERVED ? '观测' : '推测'}`
            : '未知'
      lines.push(
        `  ${block.startAt}–${block.endAt}  ${padCell(block.label, 22)}${padCell(formatDuration(block.observedMs), 10)}${proj}  [${tag}]`
      )
    }

    lines.push('')
    lines.push('【口径与证据】')
    lines.push('  真实观测：窗口区间、锁屏/休眠/暂停系统事件、文件变化行')
    lines.push('  规则推测：空闲判定、项目/分类归属（上下文识别）、网站停留时长')
    lines.push('  未知信息：无采样记录的空档、状态表 unknown')
    const checks = report.checks
    lines.push(
      `  自检：恒等式 ${checks.identityOk ? '通过' : '不通过'}（差额 ${checks.identityResidualMs}ms），应用求和 ${checks.appSumMatchesActive ? '一致' : '不一致'}，重叠区间 ${checks.overlapPairs} 对`
    )
    if (report.warnings && report.warnings.length) {
      lines.push(`  提示：${report.warnings.join('；')}`)
    }
    return lines.join('\n')
  }
}

/** 置信度取最低档（none 视为无推测） */
function worstConfidence(confidenceMs) {
  let worst = null
  for (const [conf, ms] of confidenceMs.entries()) {
    if (!ms) continue
    if (conf === 'none') continue
    if (worst == null || (QUALITY_RANK[conf] ?? 0) < (QUALITY_RANK[worst] ?? 0)) worst = conf
  }
  return worst || 'none'
}

/** 按显示宽度补齐（中文按 2 列），只用于可读文本对齐 */
function padCell(value, width) {
  const s = value == null ? '' : String(value)
  let w = 0
  for (const ch of s) w += ch.charCodeAt(0) > 255 ? 2 : 1
  if (w >= width) return s + '  '
  return s + ' '.repeat(width - w)
}

module.exports = {
  LifeLogAggregator,
  EVIDENCE,
  EVIDENCE_LABELS,
  STATE_LABELS,
  TABLES,
  DEFAULTS,
  // 工具函数导出，测试与其他模块可复用（只读、无副作用）
  mergeIntervals,
  unionMs,
  subtractAll,
  intersectPieces,
  formatDuration,
  formatClock,
  formatDate,
  startOfDay,
  startOfWeek,
  startOfMonth
}
