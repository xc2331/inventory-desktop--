'use strict'

// LifeLog AI 总结持久化（任务10-B）
//
// 职责：
//  - 只保存「已确认」的总结记录，未确认草稿只存在内存里（见 lifelog-summary-service.js）；
//  - 每次确认新增一个版本，不覆盖历史；重新生成也不会改动已确认记录；
//  - 删除采用软删除（deleted_at），历史仍可追溯。
//
// 表结构 lifelog_summaries：
//  - 周期：period_type(day/week/month) + period_label + range_start/range_end
//  - 正文：body_json（结构化正文）+ body_text（可读中文总结）
//  - 快照：stats_json（09-B 统计快照）+ model_json（模型信息）
//  - 版本：version（同一周期内递增）+ schema_version
//  - 确认：confirmed_at / confirmed_by；自动校验：needs_review / validation_json
//  - 审计：created_at / updated_at / deleted_at

const SCHEMA_VERSION = 1

const TABLE = 'lifelog_summaries'

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS lifelog_summaries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period_type TEXT NOT NULL,
    period_label TEXT NOT NULL,
    range_start INTEGER,
    range_end INTEGER,
    body_json TEXT NOT NULL,
    body_text TEXT NOT NULL,
    stats_json TEXT NOT NULL,
    model_json TEXT NOT NULL,
    prompt_version TEXT,
    schema_version INTEGER NOT NULL DEFAULT ${SCHEMA_VERSION},
    version INTEGER NOT NULL,
    needs_review INTEGER NOT NULL DEFAULT 0,
    validation_json TEXT,
    confirmed_at INTEGER NOT NULL,
    confirmed_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_lifelog_summaries_period_version
    ON lifelog_summaries(period_type, period_label, version);
  CREATE INDEX IF NOT EXISTS idx_lifelog_summaries_period
    ON lifelog_summaries(period_type, period_label, confirmed_at);
  CREATE INDEX IF NOT EXISTS idx_lifelog_summaries_confirmed
    ON lifelog_summaries(confirmed_at);
`

const SELECT_COLUMNS = `
  id, period_type, period_label, range_start, range_end,
  body_json, body_text, stats_json, model_json,
  prompt_version, schema_version, version,
  needs_review, validation_json,
  confirmed_at, confirmed_by, created_at, updated_at, deleted_at
`

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback
  try {
    return JSON.parse(value)
  } catch (e) {
    return fallback
  }
}

function rowToSummary(row) {
  if (!row) return null
  return {
    id: row.id,
    periodType: row.period_type,
    periodLabel: row.period_label,
    range: { from: row.range_start, to: row.range_end },
    body: parseJson(row.body_json, null),
    bodyText: row.body_text,
    stats: parseJson(row.stats_json, null),
    model: parseJson(row.model_json, null),
    promptVersion: row.prompt_version,
    schemaVersion: row.schema_version,
    version: row.version,
    needsReview: row.needs_review === 1,
    validation: parseJson(row.validation_json, null),
    confirmedAt: row.confirmed_at,
    confirmedBy: row.confirmed_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at
  }
}

class LifeLogSummaryStore {
  /**
   * @param {object} options
   * @param {Function} options.getDb 返回 better-sqlite3 句柄
   * @param {Function} [options.now] 注入时钟（测试用）
   * @param {object} [options.logger]
   */
  constructor(options = {}) {
    this.getDb = options.getDb || null
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.logger = options.logger || console
    this._ready = new WeakSet()
  }

  _db() {
    return typeof this.getDb === 'function' ? this.getDb() : null
  }

  _ensureSchema(db) {
    if (!db) throw new Error('数据库不可用')
    if (this._ready.has(db)) return
    db.exec(SCHEMA_SQL)
    this._ready.add(db)
  }

  _initSafe() {
    const db = this._db()
    if (!db) throw new Error('数据库不可用')
    this._ensureSchema(db)
    return db
  }

  init() {
    this._initSafe()
    return this
  }

  /**
   * 保存一份已确认总结：同一周期自动递增版本，绝不覆盖旧版本。
   * @param {object} params
   * @param {object} params.draft 草稿（含 kind/label/range/stats/summary/checks）
   * @param {string} params.bodyText 可读中文正文
   * @param {string} [params.confirmedBy]
   * @returns {{id:number, version:number, confirmedAt:number}}
   */
  saveConfirmed({ draft, bodyText, confirmedBy = null } = {}) {
    if (!draft || typeof draft !== 'object') throw new Error('缺少总结草稿')
    if (!draft.kind || !draft.label) throw new Error('草稿缺少周期信息')
    if (!draft.stats || typeof draft.stats !== 'object') throw new Error('草稿缺少统计快照')
    if (!bodyText || typeof bodyText !== 'string') throw new Error('缺少可读正文')

    const db = this._initSafe()
    const now = this.now()
    const validation = {
      numberConsistent: draft.checks ? draft.checks.numberConsistent !== false : true,
      reviewReasons: Array.isArray(draft.reviewReasons) ? draft.reviewReasons : []
    }

    const run = db.transaction(() => {
      const row = db
        .prepare(
          `SELECT COALESCE(MAX(version), 0) AS max_version
             FROM ${TABLE}
            WHERE period_type = ? AND period_label = ?`
        )
        .get(draft.kind, draft.label)
      const version = Number(row?.max_version || 0) + 1

      const info = db
        .prepare(
          `INSERT INTO ${TABLE} (
             period_type, period_label, range_start, range_end,
             body_json, body_text, stats_json, model_json,
             prompt_version, schema_version, version,
             needs_review, validation_json,
             confirmed_at, confirmed_by, created_at, updated_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .run(
          draft.kind,
          draft.label,
          Number.isFinite(draft.range?.from) ? draft.range.from : null,
          Number.isFinite(draft.range?.to) ? draft.range.to : null,
          JSON.stringify(draft.summary || {}),
          bodyText,
          JSON.stringify(draft.stats),
          JSON.stringify(draft.model || {}),
          draft.promptVersion || null,
          SCHEMA_VERSION,
          version,
          draft.needsReview ? 1 : 0,
          JSON.stringify(validation),
          now,
          confirmedBy,
          now,
          now
        )
      return { id: Number(info.lastInsertRowid), version, confirmedAt: now }
    })

    return run()
  }

  /**
   * 历史查询：默认只返回未删除记录，按确认时间倒序。
   */
  list({ periodType = null, periodLabel = null, limit = 50 } = {}) {
    const db = this._initSafe()
    const conditions = ['deleted_at IS NULL']
    const params = []
    if (periodType) {
      conditions.push('period_type = ?')
      params.push(periodType)
    }
    if (periodLabel) {
      conditions.push('period_label = ?')
      params.push(periodLabel)
    }
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50))
    params.push(safeLimit)
    const rows = db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
           FROM ${TABLE}
          WHERE ${conditions.join(' AND ')}
          ORDER BY confirmed_at DESC, id DESC
          LIMIT ?`
      )
      .all(...params)
    return rows.map(rowToSummary)
  }

  // Read only searchable fields. Statistics snapshots are fetched on demand.
  indexRows(periodType) {
    const query = this._initSafe().prepare(
      'SELECT id,period_type,period_label,range_start,range_end,confirmed_at,version,body_json ' +
      'FROM lifelog_summaries WHERE deleted_at IS NULL' + (periodType ? ' AND period_type = ?' : '') +
      ' ORDER BY confirmed_at DESC,id DESC')
    const result = []
    for (const row of query.iterate(...(periodType ? [periodType] : []))) {
      const body = parseJson(row.body_json,null)
      const categories = Array.isArray(body?.workItems) ? body.workItems.map(i=>i?.category).filter(Boolean) : []
      result.push({id:row.id,periodType:row.period_type,periodLabel:row.period_label,
        range:{from:row.range_start,to:row.range_end},confirmedAt:row.confirmed_at,version:row.version,
        headline:body?.headline || '',categories:[...new Set(categories)]})
    }
    return result
  }

  getById(id) {
    const db = this._initSafe()
    const row = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM ${TABLE} WHERE id = ? AND deleted_at IS NULL`)
      .get(Number(id))
    return rowToSummary(row)
  }

  /** 某周期最新一个已确认版本 */
  latestConfirmed(periodType, periodLabel) {
    const db = this._initSafe()
    const row = db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
           FROM ${TABLE}
          WHERE period_type = ? AND period_label = ? AND deleted_at IS NULL
          ORDER BY version DESC
          LIMIT 1`
      )
      .get(periodType, periodLabel)
    return rowToSummary(row)
  }

  /** 软删除：保留审计痕迹，历史查询不再返回 */
  remove(id) {
    const db = this._initSafe()
    const now = this.now()
    const info = db
      .prepare(
        `UPDATE ${TABLE}
            SET deleted_at = ?, updated_at = ?
          WHERE id = ? AND deleted_at IS NULL`
      )
      .run(now, now, Number(id))
    return { ok: info.changes > 0, deleted: info.changes }
  }

  count({ includeDeleted = false } = {}) {
    const db = this._initSafe()
    const sql = includeDeleted
      ? `SELECT COUNT(*) AS n FROM ${TABLE}`
      : `SELECT COUNT(*) AS n FROM ${TABLE} WHERE deleted_at IS NULL`
    return Number(db.prepare(sql).get().n || 0)
  }
}

module.exports = {
  LifeLogSummaryStore,
  TABLE: 'lifelog_summaries',
  SCHEMA_VERSION
}
