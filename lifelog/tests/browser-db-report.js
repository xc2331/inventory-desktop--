// Task06 DB inspection helper.
// Must run on Electron's Node (better-sqlite3 is built for the Electron ABI):
//   $env:ELECTRON_RUN_AS_NODE=1; node_modules\electron\dist\electron.exe lifelog\tests\browser-db-report.js --db <path>
// Options:
//   --db <path>       inventory.db path (required)
//   --rows <n>        how many recent rows to include (default 200)
//   --compact         ASCII-only slim rows for PowerShell polling
//   --out <path>      write the full JSON report to a file (UTF-8)
'use strict'

const fs = require('fs')

function arg(name, def) {
  const i = process.argv.indexOf('--' + name)
  if (i < 0) return def
  const v = process.argv[i + 1]
  if (v == null || v.startsWith('--')) return true
  return v
}

const dbPath = arg('db', null)
const rowsLimit = Number(arg('rows', 200)) || 200
const compact = arg('compact', false) === true
const outPath = arg('out', null)

function emit(obj) {
  const text = JSON.stringify(obj, null, compact ? 0 : 2)
  if (outPath) {
    try { fs.writeFileSync(outPath, JSON.stringify(obj, null, 2)) } catch (_) {}
  }
  process.stdout.write(text + '\n')
}

if (!dbPath || dbPath === true) {
  emit({ error: 'missing --db' })
  process.exit(0)
}
if (!fs.existsSync(dbPath)) {
  emit({ error: 'db-not-found', dbPath })
  process.exit(0)
}

let db
try {
  const Database = require('better-sqlite3')
  db = new Database(dbPath, { readonly: true, fileMustExist: true })
  db.pragma('busy_timeout = 2000')
} catch (e) {
  emit({ error: 'open-failed', message: e && e.message, dbPath })
  process.exit(0)
}

let tableExists = false
try {
  tableExists = Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='lifelog_browser_visits'").get()
  )
} catch (_) {}

if (!tableExists) {
  // 表在首次写入时才创建；没有浏览器记录时表不存在属于正常状态。
  emit({
    ok: true,
    dbPath,
    total: 0,
    shown: 0,
    tableMissing: true,
    byStatus: {},
    byBrowser: {},
    distinctHwnd: 0,
    privateRows: 0,
    urlRows: 0,
    nullUrlRows: 0,
    urlWithQueryOrFragment: 0,
    sensitiveDomainLeak: 0,
    duplicates: 0,
    probeMs: { count: 0, p50: null, p95: null, max: null },
    rows: []
  })
  process.exit(0)
}

const rows = db
  .prepare('SELECT * FROM lifelog_browser_visits ORDER BY id DESC LIMIT ?')
  .all(Math.max(1, rowsLimit))
const total = db.prepare('SELECT COUNT(*) AS c FROM lifelog_browser_visits').get().c

const byStatus = {}
const byBrowser = {}
const hwnds = new Set()
let privateRows = 0
let urlRows = 0
let nullUrlRows = 0
let queryLeak = 0
let sensitiveLeak = 0
const probeMs = []

for (const r of rows) {
  byStatus[r.status] = (byStatus[r.status] || 0) + 1
  byBrowser[r.browser] = (byBrowser[r.browser] || 0) + 1
  if (r.hwnd != null) hwnds.add(r.hwnd)
  if (r.private) privateRows += 1
  if (r.url) urlRows += 1
  else nullUrlRows += 1
  if (r.url && /[?#]/.test(r.url)) queryLeak += 1
  if (r.status === 'sensitive-domain' && r.url) sensitiveLeak += 1
  if (Number.isFinite(r.probe_ms)) probeMs.push(r.probe_ms)
}

// Duplicates: adjacent rows (by id ASC) with identical window/hwnd/url/status.
const asc = rows.slice().reverse()
let duplicates = 0
for (let i = 1; i < asc.length; i++) {
  const a = asc[i - 1]
  const b = asc[i]
  if (a.hwnd === b.hwnd && a.window_title === b.window_title && a.url === b.url && a.status === b.status) duplicates += 1
}

probeMs.sort((a, b) => a - b)
const pick = (q) => (probeMs.length ? probeMs[Math.min(probeMs.length - 1, Math.floor(probeMs.length * q))] : null)

if (compact) {
  emit({
    ok: true,
    total,
    rows: rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      hwnd: r.hwnd,
      browser: r.browser,
      status: r.status,
      domain: r.domain,
      url: r.url,
      private: r.private,
      probe_ok: r.probe_ok,
      probe_ms: r.probe_ms
    }))
  })
} else {
  emit({
    ok: true,
    dbPath,
    total,
    shown: rows.length,
    byStatus,
    byBrowser,
    distinctHwnd: hwnds.size,
    privateRows,
    urlRows,
    nullUrlRows,
    urlWithQueryOrFragment: queryLeak,
    sensitiveDomainLeak: sensitiveLeak,
    duplicates,
    probeMs: { count: probeMs.length, p50: pick(0.5), p95: pick(0.95), max: probeMs.length ? probeMs[probeMs.length - 1] : null },
    rows
  })
}
try { db.close() } catch (_) {}
