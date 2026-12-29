'use strict'

// LifeLog 活动状态事件落库（任务04-B）
//
// 职责边界：
//  - 只把 IdleProvider 的状态变化写入 inventory.db 的独立表 lifelog_state_events；
//  - 不参与状态检测（检测逻辑在 lifelog/collectors/idle-provider.js，已冻结）；
//  - 不改动任何既有表结构，不参与导出/上传/HTTP API。
//
// 一致性约束（任务04-B 验收）：
//  - 只在状态变化时写入；启动后的第一条初始状态强制写入（initial=true）；
//  - ts 与 state_since 单调不减 → 时间区间不重叠、不出现负时长；
//  - unknown 独立成行，不并入 active 或 idle；
//  - 任何数据库异常只记日志与失败计数，绝不向上抛出，更不会伪造已持久化。

const { STATES } = require('../lifelog/activity-sample')

const TABLE = 'lifelog_state_events'
/** 会话元信息（退出时间、退出方式），用于把日报统计截止到真实停止时刻 */
const META_TABLE = 'lifelog_state_meta'
/** 写库失败后最多暂存多少条待补写事件，防止无限堆积 */
const MAX_PENDING = 20

const LIMITS = {
  state: 16,
  source: 64
}

const VALID_STATES = new Set(Object.values(STATES))

function clip(value, max) {
  if (value == null) return null
  const s = String(value)
  if (!s) return null
  return s.length > max ? s.slice(0, max) : s
}

class LifeLogStateStore {
  constructor(options = {}) {
    this.getDb = options.getDb || null
    this.logger = options.logger || console
    this._ready = new WeakSet() // db 句柄 -> 表已确认存在
    this._statements = new WeakMap() // db 句柄 -> 预编译插入语句
    this._last = null // 最近一条已成功落库的行（仅内存，用于单调性钳制）
    this._pending = [] // 写库失败后暂存的事件，按原顺序等待补写
    // 上一次会话的结束边界：只作用于「上一次会话最后一行」，避免退出后的空档被算进时长
    this._tailCap = null // epoch ms
    this._tailCapRowId = null
    this._tailSource = null // clean-exit | unclean-exit | empty
    // 本次会话启动时间：跨会话的 idle 回溯不得早于它，否则会把软件没运行的时间算成空闲
    this._sessionStartedAt = Number(options.startTs) > 0 ? Number(options.startTs) : Date.now()
    this._stats = {
      inserted: 0,
      duplicates: 0,
      errors: 0,
      recovered: 0,
      lastError: null,
      lastInsertAt: null,
      lastAttemptAt: null
    }
  }

  /**
   * 记录一次状态事件。永不抛出，失败只累计统计并暂存重试。
   * @param {{ts:number,state:string,stateSince:number|null,awaySince:number|null,idleSeconds:number|null,source:string|null,previousState:string|null,initial?:boolean}} event
   * @returns {{inserted:boolean,reason?:string,id?:number,state?:string}}
   */
  save(event) {
    this._stats.lastAttemptAt = Date.now()
    if (!event || !VALID_STATES.has(event.state)) {
      return { inserted: false, reason: 'invalid-state' }
    }
    const db = this._db()
    if (!db) return { inserted: false, reason: 'no-db' }

    const initial = event.initial === true
    // 先确保表存在并预读库里最后一行：初始行的 previous_state 与时间单调都要用它
    try {
      this._ensureTable(db)
    } catch (e) {
      // 表不可用时不在这里抛：交给 _writeRows 统一计入失败并暂存重试
    }
    if (!initial && this._last && this._last.state === event.state && this._pending.length === 0) {
      this._stats.duplicates += 1
      return { inserted: false, reason: 'duplicate', state: event.state }
    }

    // 断库期间积压的事件先按原顺序补写，保证时间线不被后来的事件插队
    const queue = this._pending.splice(0, this._pending.length)
    const pendingCount = queue.length
    queue.push(this._toRow(event, initial))

    const res = this._writeRows(db, queue)
    if (pendingCount > 0 && res.inserted) this._stats.recovered += pendingCount
    if (!res.inserted) return { inserted: false, reason: 'db-error', state: event.state }
    return res
  }

  /**
   * 重试断库期间暂存的事件（供上层在之后的采样里调用）。
   * 只在真正写入成功后才从待写队列移除，绝不伪造已持久化。
   */
  flush() {
    if (!this._pending.length) return { inserted: false, reason: 'empty', pending: 0 }
    const db = this._db()
    if (!db) return { inserted: false, reason: 'no-db', pending: this._pending.length }
    const rows = this._pending.splice(0, this._pending.length)
    const res = this._writeRows(db, rows)
    if (res.inserted) this._stats.recovered += rows.length - this._pending.length
    return { ...res, pending: this._pending.length }
  }

  /** 按顺序写入；失败的留在 _pending 里等下次重试 */
  _writeRows(db, rows) {
    let insertedId = null
    let lastState = null
    for (const row of rows) {
      try {
        this._ensureTable(db)
        const normalized = this._normalize(row)
        const id = this._insert(db, normalized)
        this._last = {
          id,
          ts: normalized.ts,
          state: normalized.state,
          state_since: normalized.state_since
        }
        this._stats.inserted += 1
        this._stats.lastInsertAt = Date.now()
        this._stats.lastError = null
        insertedId = id
        lastState = normalized.state
      } catch (e) {
        // 写失败：不更新 _last（绝不假装已持久化），事件留在内存等待下次重试
        this._stats.errors += 1
        this._stats.lastError = e && e.message ? e.message : String(e)
        this.logger.warn?.('[lifelog] 状态写库失败（已忽略，稍后重试）:', this._stats.lastError)
        this._pending.push(row)
        if (this._pending.length > MAX_PENDING) this._pending.shift()
      }
    }
    if (insertedId == null) return { inserted: false, id: null, state: null }
    return { inserted: true, id: insertedId, state: lastState }
  }

  /** 最近 N 条状态事件（按 id 升序，便于直接看时间线） */
  recent(limit = 20) {
    const db = this._db()
    if (!db) return []
    try {
      this._ensureTable(db)
      const n = Math.max(1, Math.min(5000, Number(limit) || 20))
      return db.prepare(`SELECT * FROM ${TABLE} ORDER BY id DESC LIMIT ?`).all(n).reverse()
    } catch (e) {
      return []
    }
  }

  /** 内存里最近一条已落库的行（未落库的不算） */
  lastPersisted() {
    return this._last ? { ...this._last } : null
  }

  stats() {
    return {
      ...this._stats,
      pending: this._pending.length,
      lastPersisted: this.lastPersisted()
    }
  }

  /**
   * 时间线自检：区间重叠、负时长、unknown 时长、各状态累计时长。
   * 以「上一行的 state_since → 本行的 state_since」为上一状态的持续区间；
   * 最后一行的结束时间取 cutoff（默认当前时间），保证日报可以统计到指定截止时刻。
   * @param {number} limit 读取的最大行数
   * @param {number|null} cutoff 统计截止时间（epoch ms），缺省为 Date.now()
   */
  audit(limit = 1000, cutoff = null) {
    const rows = this.recent(limit)
    const overlaps = []
    const negatives = []
    const byState = {}
    const durations = {}
    const tailCutoff = Number.isFinite(cutoff) && cutoff > 0 ? cutoff : Date.now()
    let unknownMs = 0
    let lastTs = null
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      const since = row.state_since == null ? row.ts : row.state_since
      if (lastTs != null && row.ts < lastTs) {
        negatives.push({ id: row.id, kind: 'ts-regress', ts: row.ts, prevTs: lastTs })
      }
      if (i > 0) {
        const prevSince = rows[i - 1].state_since == null ? rows[i - 1].ts : rows[i - 1].state_since
        if (since < prevSince) {
          overlaps.push({ id: row.id, since, prevSince })
        }
      }
      lastTs = row.ts
      byState[row.state] = (byState[row.state] || 0) + 1
    }
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      const since = row.state_since == null ? row.ts : row.state_since
      const next = rows[i + 1]
      // 普通行用下一条的起点收尾；最后一行用 cutoff 收尾（持续运行/日报指定截止）
      let end = next
        ? next.state_since == null
          ? next.ts
          : next.state_since
        : tailCutoff
      // 上一次会话的最后一行还要受退出边界约束：
      // 正常退出截止到退出时间，异常退出截止到最后一次检测时间，退出后的空档不计入任何状态
      if (this._tailCapRowId != null && row.id === this._tailCapRowId) {
        end = Math.min(end, this._tailCap)
      }
      const dur = Math.max(0, end - since)
      durations[row.state] = (durations[row.state] || 0) + dur
      if (row.state === STATES.UNKNOWN) unknownMs += dur
    }
    return {
      rows: rows.length,
      firstTs: rows.length ? rows[0].ts : null,
      lastTs: rows.length ? rows[rows.length - 1].ts : null,
      cutoff: tailCutoff,
      tailCap: this._tailCap,
      tailCapRowId: this._tailCapRowId,
      tailSource: this._tailSource,
      lastState: rows.length ? rows[rows.length - 1].state : null,
      lastStateSince: rows.length
        ? rows[rows.length - 1].state_since == null
          ? rows[rows.length - 1].ts
          : rows[rows.length - 1].state_since
        : null,
      durations,
      unknownMs,
      byState,
      overlaps: overlaps.slice(0, 20),
      negatives: negatives.slice(0, 20),
      ok: overlaps.length === 0 && negatives.length === 0
    }
  }

  // ---------- 内部 ----------

  /** 取数据库句柄：getDb 本身抛错也视为无库，不向上冒泡 */
  _db() {
    try {
      return typeof this.getDb === 'function' ? this.getDb() : this.getDb
    } catch (e) {
      this._stats.lastError = e && e.message ? e.message : String(e)
      return null
    }
  }

  _ensureTable(db) {
    if (this._ready.has(db)) return
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        state TEXT NOT NULL,
        state_since INTEGER,
        away_since INTEGER,
        idle_seconds INTEGER,
        source TEXT,
        previous_state TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_lifelog_state_ts ON ${TABLE}(ts);
      CREATE INDEX IF NOT EXISTS idx_lifelog_state_state ON ${TABLE}(state);
      CREATE TABLE IF NOT EXISTS ${META_TABLE} (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at INTEGER NOT NULL
      );
    `)
    this._ready.add(db)
    this._preloadLast(db)
    this._initSession(db)
  }

  /**
   * 识别上一个会话是怎么结束的，决定尾部状态的截止边界：
   *  - 正常退出（before-quit 调过 close）：截止到记录的退出时间，退出后不再累计；
   *  - 异常退出/断电/被强杀：拿不到确认时间，只能截止到「最后一条记录的检测时间」，
   *    无法确认的时段一律不计入 active/idle；
   *  - 空库：没有需要收尾的历史。
   */
  _initSession(db) {
    let prevExit = null
    let prevStop = 0
    try {
      prevExit = this._getMeta(db, 'last_exit')
      prevStop = Number(this._getMeta(db, 'last_stop_ts')) || 0
    } catch (e) {
      // 元信息读不到按异常退出处理，宁可少算也不多算
    }
    const lastRow = this._last
    if (!lastRow) {
      this._tailCap = 0
      this._tailCapRowId = null
      this._tailSource = 'empty'
    } else if (prevExit === 'clean' && prevStop >= lastRow.ts) {
      this._tailCap = prevStop
      this._tailCapRowId = lastRow.id
      this._tailSource = 'clean-exit'
    } else {
      this._tailCap = lastRow.ts
      this._tailCapRowId = lastRow.id
      this._tailSource = 'unclean-exit'
    }
    try {
      this._setMeta(db, 'last_exit', 'running')
      this._setMeta(db, 'session_start', String(Date.now()))
      this._setMeta(db, 'last_stop_ts', '0')
    } catch (e) {
      this._stats.errors += 1
      this._stats.lastError = e && e.message ? e.message : String(e)
    }
  }

  _getMeta(db, key) {
    const row = db.prepare(`SELECT value FROM ${META_TABLE} WHERE key = ?`).get(key)
    return row ? row.value : null
  }

  _setMeta(db, key, value) {
    db.prepare(
      `INSERT INTO ${META_TABLE} (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(key, value == null ? null : String(value), Date.now())
  }

  /**
   * 正常退出时登记真实停止时间。之后生成的日报不会再把退出后的时间算进来。
   * 写库失败时返回 ok:false —— 不能确认停止时间，下次启动会按异常退出处理。
   */
  close(reason = 'clean', ts = Date.now()) {
    const db = this._db()
    if (!db) return { ok: false, reason: 'no-db' }
    try {
      this._ensureTable(db)
      this._setMeta(db, 'last_stop_ts', String(ts))
      this._setMeta(db, 'last_stop_reason', reason || 'clean')
      this._setMeta(db, 'last_exit', 'clean')
      this._tailCap = ts
      this._tailCapRowId = this._last ? this._last.id : null
      this._tailSource = 'clean-exit'
      return { ok: true, ts, reason }
    } catch (e) {
      this._stats.errors += 1
      this._stats.lastError = e && e.message ? e.message : String(e)
      this.logger.warn?.('[lifelog-state] 登记退出时间失败:', e && e.message)
      return { ok: false, reason: 'db-error' }
    }
  }

  /** 重启后继承库里的最后状态：保证 ts / state_since 在进程之间也单调不减 */
  _preloadLast(db) {
    try {
      const row = db
        .prepare(`SELECT id, ts, state, state_since FROM ${TABLE} ORDER BY id DESC LIMIT 1`)
        .get()
      if (row) {
        this._last = {
          id: row.id,
          ts: row.ts,
          state: row.state,
          state_since: row.state_since == null ? row.ts : row.state_since
        }
      }
    } catch (e) {
      // 读不到历史只影响去重与钳制，不影响后续写入
    }
  }

  /** 把状态样本整理成入库行；initial 行的 previous_state 用库里上一行的真实状态 */
  _toRow(event, initial) {
    const ts = Number(event.ts)
    const safeTs = Number.isFinite(ts) && ts > 0 ? ts : Date.now()
    const rawSince = Number(event.stateSince)
    const stateSince = Number.isFinite(rawSince) && rawSince > 0 ? rawSince : null
    const rawAway = Number(event.awaySince)
    const awaySince = Number.isFinite(rawAway) && rawAway > 0 ? rawAway : null
    const rawIdle = Number(event.idleSeconds)
    const idleSeconds =
      event.idleSeconds == null || !Number.isFinite(rawIdle) || rawIdle < 0 ? null : Math.round(rawIdle)
    const previousState = initial && this._last ? this._last.state : clip(event.previousState, LIMITS.state)
    return {
      ts: safeTs,
      state: event.state,
      state_since: stateSince,
      away_since: awaySince,
      idle_seconds: idleSeconds,
      source: clip(event.source, LIMITS.source),
      previous_state: previousState,
      created_at: Date.now(),
      initial: initial === true
    }
  }

  /**
   * 单调性钳制（ts 与 state_since 分别处理，互不牵连）：
   *  - ts 是检测时间，只需对本进程上一条 ts 单调不减；
   *  - state_since 是状态真实起点，只要求不早于上一条 state_since；
   *    允许早于上一条 ts —— IdleProvider 会把 idle 起点回溯到最后一次输入，
   *    这样 AFK 检测延迟才不会被算进上一条 active 的有效时长。
   */
  _normalize(row) {
    const out = { ...row }
    const last = this._last
    const lastSince = last ? (last.state_since == null ? last.ts : last.state_since) : 0
    const lastTs = last ? last.ts : 0
    // 1) 检测时间单调不减
    if (out.ts < lastTs) out.ts = lastTs
    // 2) 状态起点只对上一条状态起点单调不减（不设 ts 下限，保留回溯）
    if (out.state_since == null) out.state_since = out.ts
    else if (out.state_since < lastSince) out.state_since = lastSince
    // 2b) 跨会话：本次启动前的时间不算。IdleProvider 的 idle 回溯只在本次会话内有效，
    //     否则重启后的第一条 idle 会把软件没运行的那段时间也算成空闲。
    if (row.initial === true && this._sessionStartedAt > 0 && out.state_since < this._sessionStartedAt) {
      out.state_since = this._sessionStartedAt
    }
    // 3) 起点不得晚于检测时间：这是数据本身的合法性约束，与上一条无关
    if (out.state_since > out.ts) out.state_since = out.ts
    if (out.away_since != null && out.away_since > out.ts) out.away_since = out.ts
    // initial 只是内部标记，不能出现在 INSERT 的命名参数里
    delete out.initial
    return out
  }

  _insert(db, row) {
    let stmt = this._statements.get(db)
    if (!stmt) {
      stmt = db.prepare(`
        INSERT INTO ${TABLE}
          (ts, state, state_since, away_since, idle_seconds, source, previous_state, created_at)
        VALUES
          (@ts, @state, @state_since, @away_since, @idle_seconds, @source, @previous_state, @created_at)
      `)
      this._statements.set(db, stmt)
    }
    const info = stmt.run(row)
    return info.lastInsertRowid
  }
}

module.exports = { LifeLogStateStore, TABLE }
