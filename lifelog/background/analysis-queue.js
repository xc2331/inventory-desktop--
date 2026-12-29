'use strict'

const crypto = require('crypto')

const SCHEMA = `
CREATE TABLE IF NOT EXISTS lifelog_analysis_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  checkpoint_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  last_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lifelog_analysis_jobs_active_key
  ON lifelog_analysis_jobs(dedupe_key) WHERE status IN ('pending', 'running');
CREATE INDEX IF NOT EXISTS idx_lifelog_analysis_jobs_ready
  ON lifelog_analysis_jobs(status, available_at, lease_until);
`

function json(value) {
  const result = JSON.stringify(value == null ? null : value)
  if (typeof result !== 'string' || Buffer.byteLength(result) > 65536) throw new RangeError('job data exceeds 64 KiB')
  return result
}

/** SQLite-backed queue. Claims and leases are transactional across processes. */
class AnalysisQueue {
  constructor({ getDb, now = Date.now, leaseMs = 120000, reportKinds = null } = {}) {
    if (typeof getDb !== 'function') throw new TypeError('getDb is required')
    this.getDb = getDb; this.now = now; this.leaseMs = Math.max(1000, Number(leaseMs) || 120000)
    this.reportKinds = Array.isArray(reportKinds) ? new Set(reportKinds) : null
    this.ready = new WeakSet()
  }
  db() {
    const db = this.getDb()
    if (!db) throw new Error('database unavailable')
    if (!this.ready.has(db)) { db.exec(SCHEMA); this.ready.add(db) }
    return db
  }
  enqueue({ kind, dedupeKey, payload = null, availableAt = this.now() }) {
    if (typeof kind !== 'string' || !kind.trim() || kind.length > 64 || typeof dedupeKey !== 'string' || !dedupeKey.trim() || dedupeKey.length > 256) throw new TypeError('invalid job kind or deduplication key')
    if (!Number.isFinite(availableAt)) throw new TypeError('invalid availableAt')
    const db = this.db(), at = this.now(), encoded = json(payload)
    const transaction = db.transaction(() => {
      const existing = db.prepare("SELECT id FROM lifelog_analysis_jobs WHERE dedupe_key=? AND status IN ('pending','running')").get(dedupeKey)
      if (existing) return { id: existing.id, created: false }
      const result = db.prepare(`INSERT INTO lifelog_analysis_jobs
        (kind,dedupe_key,payload_json,status,available_at,created_at,updated_at)
        VALUES (?,?,?,'pending',?,?,?)`).run(kind, dedupeKey, encoded, availableAt, at, at)
      return { id: Number(result.lastInsertRowid), created: true }
    })
    return transaction.immediate()
  }
  claim(at = this.now()) {
    const db = this.db()
    const transaction = db.transaction(() => {
      const row = db.prepare(`SELECT * FROM lifelog_analysis_jobs
        WHERE ((status='pending' AND available_at<=?) OR (status='running' AND lease_until<=?))
          AND (kind<>'report' OR NOT EXISTS(SELECT 1 FROM lifelog_analysis_jobs v WHERE v.kind='visual' AND v.status IN ('pending','running')))
          AND (kind<>'report' OR coalesce((SELECT max(completed_at) FROM lifelog_analysis_jobs WHERE kind='report' AND status='complete'),0)<=?)
          AND (kind<>'report' OR ?=1 OR (?=1 AND dedupe_key LIKE 'report:day:%') OR (?=1 AND dedupe_key LIKE 'report:week:%') OR (?=1 AND dedupe_key LIKE 'report:month:%'))
        ORDER BY CASE WHEN kind='visual' THEN 0 ELSE 1 END,available_at,id LIMIT 1`).get(at, at, at-300000, this.reportKinds===null?1:0, this.reportKinds?.has('day')?1:0, this.reportKinds?.has('week')?1:0, this.reportKinds?.has('month')?1:0)
      if (!row) return null
      const token = crypto.randomBytes(16).toString('hex')
      const result = db.prepare(`UPDATE lifelog_analysis_jobs SET status='running',lease_token=?,lease_until=?,updated_at=?
        WHERE id=? AND ((status='pending' AND available_at<=?) OR (status='running' AND lease_until<=?))`)
        .run(token, at + this.leaseMs, at, row.id, at, at)
      if (result.changes !== 1) return null
      return { id: row.id, kind: row.kind, dedupeKey: row.dedupe_key, payload: JSON.parse(row.payload_json),
        checkpoint: row.checkpoint_json ? JSON.parse(row.checkpoint_json) : null, attempts: row.attempts, leaseToken: token }
    })
    return transaction.immediate()
  }
  nextAvailableAt() {
    const row = this.db().prepare(`SELECT min(CASE WHEN status='pending' THEN available_at ELSE lease_until END) AS at
      FROM lifelog_analysis_jobs WHERE status IN ('pending','running')`).get()
    return row?.at == null ? null : Number(row.at)
  }
  renew(job, at = this.now()) {
    return this.db().prepare("UPDATE lifelog_analysis_jobs SET lease_until=?,updated_at=? WHERE id=? AND status='running' AND lease_token=? AND lease_until>?")
      .run(at + this.leaseMs, at, job.id, job.leaseToken, at).changes === 1
  }
  checkpoint(job, value) {
    const at = this.now()
    return this.db().prepare("UPDATE lifelog_analysis_jobs SET checkpoint_json=?,updated_at=? WHERE id=? AND status='running' AND lease_token=? AND lease_until>?")
      .run(json(value), at, job.id, job.leaseToken, at).changes === 1
  }
  complete(job) {
    const at = this.now()
    return this.db().prepare("UPDATE lifelog_analysis_jobs SET status='complete',completed_at=?,updated_at=?,lease_token=NULL,lease_until=NULL WHERE id=? AND status='running' AND lease_token=? AND lease_until>?")
      .run(at, at, job.id, job.leaseToken, at).changes === 1
  }
  requeue(job, { availableAt = this.now(), reason = 'interrupted' } = {}) {
    const at = this.now()
    if (!Number.isFinite(availableAt)) throw new TypeError('invalid availableAt')
    return this.db().prepare(`UPDATE lifelog_analysis_jobs SET status='pending',available_at=?,last_reason=?,
      attempts=attempts+?,updated_at=?,lease_token=NULL,lease_until=NULL
      WHERE id=? AND status='running' AND lease_token=? AND lease_until>?`)
      .run(availableAt, String(reason).slice(0, 64), String(reason).startsWith('failed') ? 1 : 0, at, job.id, job.leaseToken, at).changes === 1
  }
}
module.exports = { AnalysisQueue, SCHEMA }
