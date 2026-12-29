'use strict'
const { dayStart } = require('./scheduler')
class VisionStore {
  constructor(getDb) { this.getDb = getDb }
  ensure() {
    const db = this.getDb()
    if (!db) throw new Error('database unavailable')
    db.exec(`CREATE TABLE IF NOT EXISTS lifelog_visual_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, app TEXT, window_id INTEGER,
      session_id TEXT, project_key TEXT, document_name TEXT, project_name TEXT, project_path TEXT,
      mode TEXT NOT NULL, status TEXT NOT NULL, result_json TEXT, image_hash TEXT, cache_path TEXT,
      finished_at INTEGER, calls INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER, cpu_ms REAL, rss_delta INTEGER, error TEXT
    ); CREATE INDEX IF NOT EXISTS idx_lifelog_visual_ts ON lifelog_visual_observations(ts);`)
    const columns = new Set(db.pragma('table_info(lifelog_visual_observations)').map(c => c.name))
    if (!columns.has('cpu_ms')) db.exec('ALTER TABLE lifelog_visual_observations ADD COLUMN cpu_ms REAL')
    if (!columns.has('rss_delta')) db.exec('ALTER TABLE lifelog_visual_observations ADD COLUMN rss_delta INTEGER')
    return db
  }
  history(now) {
    const db = this.ensure()
    const count = db.prepare('SELECT count(*) n FROM lifelog_visual_observations WHERE ts >= ? AND ts < ?').get(dayStart(now), now + 1).n
    const last = db.prepare("SELECT ts FROM lifelog_visual_observations WHERE project_key=? AND status='complete' ORDER BY ts DESC LIMIT 1")
    return { count, lastByKey: key => last.get(key)?.ts || 0 }
  }
  create(sample, mode, hash) {
    const db = this.ensure(), c = sample.context || {}
    const project = String(c.projectPath || c.projectName || sample.projectPath || '').trim().toLowerCase()
    const key = `${String(sample.app || '').trim().toLowerCase()}\u0000${project}`
    const observedAt = Number.isFinite(sample.timestamp) ? sample.timestamp : Date.now()
    return Number(db.prepare(`INSERT INTO lifelog_visual_observations (ts,app,window_id,session_id,project_key,document_name,project_name,project_path,mode,status,image_hash) VALUES (?,?,?,?,?,?,?,?,?,'pending',?)`).run(observedAt,sample.app,sample.windowId,sample.sessionId || null,key,c.documentName || null,c.projectName || null,c.projectPath || null,mode,hash).lastInsertRowid)
  }
  finish(id, values) {
    this.ensure().prepare(`UPDATE lifelog_visual_observations SET status=?,result_json=?,cache_path=?,finished_at=?,calls=?,duration_ms=?,cpu_ms=?,rss_delta=?,error=? WHERE id=?`).run(values.status, values.result ? JSON.stringify(values.result) : null, values.cachePath || null, Date.now(),values.calls || 0,values.durationMs || 0,values.cpuMs ?? null,values.rssDelta ?? null,values.error || null,id)
  }
  countCall(id) { this.ensure().prepare('UPDATE lifelog_visual_observations SET calls=calls+1 WHERE id=?').run(id) }
  status(now) {
    const row = this.ensure().prepare('SELECT count(*) count, coalesce(sum(calls),0) calls, max(ts) lastAt FROM lifelog_visual_observations WHERE ts>=?').get(dayStart(now))
    const last = this.ensure().prepare('SELECT status,error,duration_ms,cpu_ms,rss_delta FROM lifelog_visual_observations ORDER BY id DESC LIMIT 1').get()
    return { ...row, last: last || null }
  }
}
module.exports = { VisionStore }
