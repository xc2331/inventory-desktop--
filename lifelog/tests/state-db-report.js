'use strict'

// 任务04-B 状态事件表导出与自检：读取 lifelog_state_events，输出 JSON。
// 运行（Electron 的 Node 运行时，与 better-sqlite3 的 ABI 匹配）：
//   $env:ELECTRON_RUN_AS_NODE=1
//   electron.exe lifelog/tests/state-db-report.js --db <path> [--rows 200] [--out file.json]

const path = require('path')
const fs = require('fs')
const Database = require('better-sqlite3')

function parseArgs(argv) {
  const out = { db: '', rows: 200, out: '', cutoff: 0, live: false }
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--db') out.db = argv[++i]
    else if (a === '--rows') out.rows = Number(argv[++i]) || 200
    else if (a === '--out') out.out = argv[++i]
    else if (a === '--cutoff') out.cutoff = Number(argv[++i]) || 0
    else if (a === '--live') out.live = true
  }
  return out
}

const args = parseArgs(process.argv)
if (!args.db || !fs.existsSync(args.db)) {
  console.error(`db not found: ${args.db}`)
  process.exit(2)
}

const db = new Database(args.db, { readonly: true })
const report = {
  db: path.resolve(args.db),
  table: 'lifelog_state_events',
  exists: false,
  total: 0,
  rows: [],
  durations: {},
  unknownMs: 0,
  overlapCount: 0,
  negativeCount: 0,
  tsRegressCount: 0,
  duplicateConsecutive: 0,
  ok: true,
  error: null
}

try {
  const tbl = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='lifelog_state_events'")
    .get()
  if (tbl) {
    report.exists = true
    const total = db.prepare('SELECT COUNT(*) AS n FROM lifelog_state_events').get()
    report.total = total ? total.n : 0
    const rows = db
      .prepare('SELECT * FROM lifelog_state_events ORDER BY id DESC LIMIT ?')
      .all(Math.max(1, args.rows))
      .reverse()
    report.rows = rows

    // 区间自检：以上一行的 state_since 到本行 state_since 为上一状态区间
    let prev = null
    for (const r of rows) {
      const since = r.state_since == null ? r.ts : r.state_since
      if (prev) {
        const prevSince = prev.state_since == null ? prev.ts : prev.state_since
        if (since < prevSince) report.overlapCount += 1
        if (r.ts < prev.ts) report.tsRegressCount += 1
        if (r.state === prev.state) report.duplicateConsecutive += 1
      }
      prev = r
    }
    // 最后一行没有下一条 state_since：用 cutoff 收尾，保证能统计到指定截止时间
    const cutoff = args.cutoff > 0 ? args.cutoff : Date.now()
    report.cutoff = cutoff
    const tail = rows.length ? rows[rows.length - 1] : null
    report.lastState = tail ? tail.state : null
    report.lastStateSince = tail ? (tail.state_since == null ? tail.ts : tail.state_since) : null

    // 会话退出边界：正常退出截止到退出时间；异常退出截止到最后一次检测时间；
    // --live 表示程序此刻仍在运行，可以统计到 cutoff。
    let tailCap = null
    let tailSource = 'live'
    try {
      const metaRows = db.prepare('SELECT key, value FROM lifelog_state_meta').all()
      const meta = {}
      for (const m of metaRows) meta[m.key] = m.value
      report.meta = meta
      if (!args.live && tail) {
        const stopTs = Number(meta.last_stop_ts) || 0
        if (meta.last_exit === 'clean' && stopTs >= tail.ts) {
          tailCap = stopTs
          tailSource = 'clean-exit'
        } else {
          tailCap = tail.ts
          tailSource = 'unclean-exit'
        }
      }
    } catch (e) {
      report.metaError = e && e.message
    }
    report.tailCap = tailCap
    report.tailSource = tailSource
    const tailEnd = tailCap == null ? cutoff : Math.min(cutoff, tailCap)
    report.lastStateDurationMs = tail ? Math.max(0, tailEnd - report.lastStateSince) : 0
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i]
      const since = r.state_since == null ? r.ts : r.state_since
      const next = rows[i + 1]
      let end = next ? (next.state_since == null ? next.ts : next.state_since) : tailEnd
      if (tailCap != null && i === rows.length - 1) end = Math.min(end, tailCap)
      const dur = end - since
      if (dur < 0) report.negativeCount += 1
      report.durations[r.state] = (report.durations[r.state] || 0) + Math.max(0, dur)
      if (r.state === 'unknown') report.unknownMs += Math.max(0, dur)
    }
    report.ok =
      report.overlapCount === 0 && report.negativeCount === 0 && report.tsRegressCount === 0

    // 顺带核对任务06 的浏览记录是否也在恢复后继续增长（只读，不改动）
    try {
      const bv = db
        .prepare("SELECT COUNT(*) AS n, MAX(ts) AS last FROM lifelog_browser_visits")
        .get()
      report.browserVisits = bv ? { total: bv.n, lastTs: bv.last } : null
    } catch (_) {
      report.browserVisits = null
    }
  }
} catch (e) {
  report.error = e && e.message
  report.ok = false
} finally {
  try {
    db.close()
  } catch (_) {
    /* ignore */
  }
}

const text = JSON.stringify(report)
if (args.out) {
  const dir = path.dirname(path.resolve(args.out))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.resolve(args.out), JSON.stringify(report, null, 2), 'utf-8')
}
process.stdout.write(text + '\n')
