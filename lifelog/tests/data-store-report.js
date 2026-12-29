'use strict'

// LifeLog 数据持久化验收脚本（任务09-A）
// 用独立临时库模拟 3 次会话（含锁屏空档、异常退出、正常退出），再执行真实 SQL 打印结果。
// 运行：
//   $env:ELECTRON_RUN_AS_NODE='1'; & ".\node_modules\electron\dist\electron.exe" lifelog\tests\data-store-report.js
//
// 说明：脚本只使用临时库，不碰真实 inventory.db，也不改任何现有数据。

const fs = require('fs')
const os = require('os')
const path = require('path')
const Database = require('better-sqlite3')
const { LifeLogDataStore, TABLES } = require('../../electron/lifelog-data-store')

const MIN = 60 * 1000
const T0 = new Date(2026, 11, 17, 9, 0, 0).getTime() // 本地 09:00
const quiet = { info() {}, warn() {}, error() {}, debug() {} }
let NOW = T0

function sample(ts, extra = {}) {
  return {
    timestamp: ts,
    app: extra.app || 'Code',
    pid: extra.pid || 100,
    windowId: extra.windowId === undefined ? 101 : extra.windowId,
    title: extra.title || 'main.js',
    url: null,
    filePath: extra.filePath || null,
    projectPath: extra.projectPath || null,
    idleSeconds: 0,
    state: extra.state || 'active',
    source: 'win-event:report',
    quality: 'high',
    context: {
      app: extra.app || 'Code',
      category: extra.category || 'coding',
      documentName: extra.documentName || 'main.js',
      projectName: extra.projectName === undefined ? 'demo' : extra.projectName,
      filePath: extra.filePath || null,
      projectPath: extra.projectPath === undefined ? 'D:\\code\\demo' : extra.projectPath,
      confidence: 'high'
    }
  }
}

function fileAct(ts, extra = {}) {
  return {
    ts,
    updatedAt: ts,
    action: extra.action || 'change',
    filePath: extra.filePath || 'D:\\code\\demo\\main.js',
    relativePath: extra.relativePath || 'main.js',
    fileName: extra.fileName || 'main.js',
    ext: extra.ext || 'js',
    projectRoot: extra.projectRoot || 'D:\\code\\demo',
    projectName: extra.projectName || 'demo',
    gitBranch: extra.gitBranch === undefined ? 'main' : extra.gitBranch,
    gitDirty: extra.gitDirty === undefined ? true : extra.gitDirty,
    app: extra.app === undefined ? 'Code' : extra.app,
    appCategory: extra.appCategory === undefined ? 'coding' : extra.appCategory,
    userLikely: extra.userLikely === undefined ? true : extra.userLikely,
    confidence: extra.confidence || 'high',
    reason: extra.reason || 'foreground-document',
    eventCount: 2
  }
}

function makeStore(db, sessionId, startedAt) {
  return new LifeLogDataStore({
    getDb: () => db,
    logger: quiet,
    now: () => NOW,
    sessionId,
    startedAt,
    flushIntervalMs: 60000 // 报告里手动 flush
  })
}

// ---------- 造数据：3 次会话 ----------
function seed(db) {
  // 会话 1：09:00-09:30，Code 5 分钟 → Chrome 5 分钟 → 锁屏 5 分钟 → Chrome 5 分钟 → 空闲 10 分钟
  NOW = T0
  const s1 = makeStore(db, '20261217T090000-s1', T0)
  s1.start()
  s1.recordSample(sample(T0, { windowId: 101, app: 'Code', title: 'main.js' }))
  NOW = T0 + 5 * MIN
  s1.recordSample(sample(NOW, { windowId: 101, app: 'Code', title: 'main.js' }))
  s1.recordFileActivity(fileAct(T0 + 2 * MIN))
  s1.recordSample(sample(NOW, {
    windowId: 303,
    app: 'chrome',
    title: 'GitHub - demo',
    category: 'browsing',
    documentName: 'GitHub - demo',
    projectName: null
  }))
  NOW = T0 + 10 * MIN
  s1.recordSample(sample(NOW, {
    windowId: 303,
    app: 'chrome',
    title: 'GitHub - demo',
    category: 'browsing',
    documentName: 'GitHub - demo',
    projectName: null
  }))
  // 锁屏：结束 Chrome 区间；之后 5 分钟空档不计时长
  s1.recordStateChange('locked')
  s1.recordFileActivity(fileAct(NOW + 2 * MIN, {
    filePath: 'D:\\code\\demo\\dist\\bundle.js',
    fileName: 'bundle.js',
    relativePath: 'dist\\bundle.js',
    app: 'Code',
    userLikely: false,
    confidence: 'low',
    reason: 'user-away'
  }))
  NOW = T0 + 15 * MIN
  s1.recordStateChange('active')
  s1.recordSample(sample(NOW, {
    windowId: 303,
    app: 'chrome',
    title: 'GitHub - demo',
    category: 'browsing',
    documentName: 'GitHub - demo',
    projectName: null
  }))
  NOW = T0 + 20 * MIN
  s1.recordSample(sample(NOW, {
    windowId: 303,
    app: 'chrome',
    title: 'GitHub - demo',
    category: 'browsing',
    documentName: 'GitHub - demo',
    projectName: null
  }))
  s1.recordStateChange('idle')
  s1.recordSample(sample(NOW, {
    windowId: 303,
    app: 'chrome',
    title: 'GitHub - demo',
    category: 'browsing',
    documentName: 'GitHub - demo',
    projectName: null,
    state: 'idle'
  }))
  NOW = T0 + 30 * MIN
  s1.recordSample(sample(NOW, {
    windowId: 303,
    app: 'chrome',
    title: 'GitHub - demo',
    category: 'browsing',
    documentName: 'GitHub - demo',
    projectName: null,
    state: 'idle'
  }))
  s1.close('app-quit')

  // 会话 2：09:40 开始，09:45 后异常退出（不调用 close）
  NOW = T0 + 40 * MIN
  const s2 = makeStore(db, '20261217T094000-s2', NOW)
  s2.start()
  s2.recordSample(sample(NOW, {
    windowId: 202,
    app: 'EXCEL',
    title: '报表.xlsx - Excel',
    category: 'office',
    documentName: '报表.xlsx',
    projectName: null,
    filePath: 'D:\\work\\报表.xlsx',
    projectPath: null
  }))
  NOW = T0 + 45 * MIN
  s2.recordSample(sample(NOW, {
    windowId: 202,
    app: 'EXCEL',
    title: '报表.xlsx - Excel',
    category: 'office',
    documentName: '报表.xlsx',
    projectName: null,
    filePath: 'D:\\work\\报表.xlsx',
    projectPath: null
  }))
  s2.recordFileActivity(fileAct(T0 + 42 * MIN, {
    filePath: 'D:\\work\\报表.xlsx',
    relativePath: '报表.xlsx',
    fileName: '报表.xlsx',
    ext: 'xlsx',
    projectRoot: 'D:\\work',
    projectName: 'work',
    gitBranch: null,
    gitDirty: null,
    app: 'EXCEL',
    appCategory: 'office'
  }))
  s2.recordFileActivity(fileAct(T0 + 44 * MIN, {
    filePath: 'D:\\code\\demo\\cache.tmp',
    fileName: 'cache.tmp',
    relativePath: 'cache.tmp',
    app: null,
    appCategory: null,
    userLikely: null,
    confidence: 'low',
    reason: 'no-window-context'
  }))
  s2.flush()
  // 不 close：模拟进程被杀

  // 会话 3：10:10 启动时收尾会话 2，10:12 正常退出
  NOW = T0 + 70 * MIN
  const s3 = makeStore(db, '20261217T101000-s3', NOW)
  s3.start()
  s3.recordSample(sample(NOW, {
    windowId: 404,
    app: 'WindowsTerminal',
    title: 'powershell',
    category: 'terminal',
    documentName: 'powershell',
    projectName: null,
    projectPath: null
  }))
  NOW = T0 + 72 * MIN
  s3.recordSample(sample(NOW, {
    windowId: 404,
    app: 'WindowsTerminal',
    title: 'powershell',
    category: 'terminal',
    documentName: 'powershell',
    projectName: null,
    projectPath: null
  }))
  s3.recordFileActivity(fileAct(T0 + 71 * MIN, {
    filePath: 'D:\\code\\demo\\build.log',
    fileName: 'build.log',
    relativePath: 'build.log',
    app: null,
    appCategory: null,
    userLikely: null,
    confidence: 'low',
    reason: 'no-window-context'
  }))
  const closed = s3.close('app-quit')
  return { s1, s2, s3, closed }
}

// ---------- 输出 ----------
const pad = (v, w) => {
  const s = v == null ? '' : String(v)
  return s.length >= w ? s : s + ' '.repeat(w - s.length)
}

function printRows(rows, columns) {
  if (!rows.length) {
    console.log('  (无数据)')
    return
  }
  const widths = columns.map((c) => Math.max(c.title.length, ...rows.map((r) => String(r[c.key] == null ? '' : r[c.key]).length)))
  console.log('  ' + columns.map((c, i) => pad(c.title, widths[i])).join('  '))
  console.log('  ' + widths.map((w) => '-'.repeat(w)).join('  '))
  for (const r of rows) {
    console.log('  ' + columns.map((c, i) => pad(r[c.key], widths[i])).join('  '))
  }
}

function sql(db, title, statement, params = []) {
  console.log(`\n${title}`)
  console.log('SQL> ' + statement.replace(/\s+/g, ' ').trim())
  const rows = params.length ? db.prepare(statement).all(...params) : db.prepare(statement).all()
  return rows
}

function main() {
  const dbPath = path.join(os.tmpdir(), `lifelog-data-report-${Date.now()}.db`)
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  const stores = seed(db)

  console.log('=== LifeLog 数据持久化报告（任务09-A）===')
  console.log(`独立测试库：${dbPath}`)
  console.log(`会话：${stores.s1.sessionId} / ${stores.s2.sessionId} / ${stores.s3.sessionId}`)
  console.log(`正常退出保存：${stores.closed.ok ? '是' : '否'}（写入 ${stores.closed.stats.written} 条，待写 ${stores.closed.stats.pending}，丢弃 ${stores.closed.stats.dropped}）`)

  console.log('\n--- 1. 表结构（列名）---')
  for (const name of Object.values(TABLES)) {
    const cols = db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name)
    console.log(`  ${name}: ${cols.join(', ')}`)
  }

  const sessions = sql(
    db,
    '--- 2. 会话列表（3 次会话，含异常退出收尾）---',
    `SELECT session_id,
            datetime(started_at/1000, 'unixepoch', 'localtime') AS started,
            datetime(ended_at/1000, 'unixepoch', 'localtime') AS ended,
            exit_type,
            CASE WHEN ended_at IS NULL THEN NULL ELSE (ended_at - started_at)/1000 END AS wall_seconds
       FROM lifelog_sessions ORDER BY started_at`
  )
  printRows(sessions, [
    { key: 'session_id', title: 'session_id' },
    { key: 'started', title: 'started' },
    { key: 'ended', title: 'ended' },
    { key: 'exit_type', title: 'exit_type' },
    { key: 'wall_seconds', title: '挂钟秒' }
  ])

  const windows = sql(
    db,
    '--- 3. 窗口区间时间线（观测数据）---',
    `SELECT session_id, window_id, app, state,
            strftime('%H:%M:%S', started_at/1000, 'unixepoch', 'localtime') AS start_at,
            strftime('%H:%M:%S', COALESCE(ended_at, last_seen_at)/1000, 'unixepoch', 'localtime') AS end_at,
            duration_ms/1000 AS seconds,
            COALESCE(end_reason, '(open)') AS end_reason
       FROM lifelog_window_events ORDER BY started_at`
  )
  printRows(windows, [
    { key: 'session_id', title: 'session' },
    { key: 'window_id', title: 'hwnd' },
    { key: 'app', title: 'app' },
    { key: 'state', title: 'state' },
    { key: 'start_at', title: 'start' },
    { key: 'end_at', title: 'end' },
    { key: 'seconds', title: '秒' },
    { key: 'end_reason', title: 'end_reason' }
  ])

  const usage = sql(
    db,
    '--- 4. 按应用聚合（区间按会话边界裁剪，锁屏/退出空档不计）---',
    `SELECT COALESCE(w.app, '(unknown)') AS app,
            w.state,
            COUNT(*) AS segments,
            SUM(MAX(0,
              MIN(COALESCE(w.ended_at, w.last_seen_at, w.started_at), COALESCE(s.ended_at, ?))
              - MAX(w.started_at, ?)
            ))/1000 AS seconds
       FROM lifelog_window_events w
       JOIN lifelog_sessions s ON s.session_id = w.session_id
      WHERE w.started_at < ?
        AND COALESCE(w.ended_at, w.last_seen_at, w.started_at) > ?
      GROUP BY app, w.state ORDER BY seconds DESC`,
    [T0 + 120 * MIN, T0, T0 + 120 * MIN, T0]
  )
  printRows(usage, [
    { key: 'app', title: 'app' },
    { key: 'state', title: 'state' },
    { key: 'segments', title: '区间数' },
    { key: 'seconds', title: '秒' }
  ])

  const contexts = sql(
    db,
    '--- 5. 应用上下文（推测结果，inferred=1）---',
    `SELECT session_id, window_id,
            strftime('%H:%M:%S', ts/1000, 'unixepoch', 'localtime') AS at,
            app, category, document_name, project_name, confidence, inferred
       FROM lifelog_context_events ORDER BY ts`
  )
  printRows(contexts, [
    { key: 'session_id', title: 'session' },
    { key: 'window_id', title: 'hwnd' },
    { key: 'at', title: 'at' },
    { key: 'app', title: 'app' },
    { key: 'category', title: 'category' },
    { key: 'document_name', title: 'document' },
    { key: 'project_name', title: 'project' },
    { key: 'confidence', title: 'conf' },
    { key: 'inferred', title: 'inferred' }
  ])

  const files = sql(
    db,
    '--- 6. 文件活动（userLikely 三态 + 可选窗口关联）---',
    `SELECT session_id, window_id,
            strftime('%H:%M:%S', ts/1000, 'unixepoch', 'localtime') AS at,
            action, file_name, project_name, app,
            CASE user_likely WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'NULL' END AS user_likely,
            confidence, reason
       FROM lifelog_file_activities ORDER BY ts`
  )
  printRows(files, [
    { key: 'session_id', title: 'session' },
    { key: 'window_id', title: 'hwnd' },
    { key: 'at', title: 'at' },
    { key: 'action', title: 'action' },
    { key: 'file_name', title: 'file' },
    { key: 'project_name', title: 'project' },
    { key: 'app', title: 'app' },
    { key: 'user_likely', title: 'userLikely' },
    { key: 'confidence', title: 'conf' },
    { key: 'reason', title: 'reason' }
  ])

  const verdicts = sql(
    db,
    '--- 7. 文件活动三态统计（有窗口关联的条数）---',
    `SELECT CASE WHEN user_likely IS NULL THEN 'unknown(不推测)'
                 WHEN user_likely = 1 THEN 'user(用户操作)'
                 ELSE 'background(后台)' END AS verdict,
            COUNT(*) AS n,
            SUM(CASE WHEN window_id IS NOT NULL THEN 1 ELSE 0 END) AS with_window
       FROM lifelog_file_activities GROUP BY verdict ORDER BY n DESC`
  )
  printRows(verdicts, [
    { key: 'verdict', title: 'verdict' },
    { key: 'n', title: '条数' },
    { key: 'with_window', title: '有窗口关联' }
  ])

  const boundary = sql(
    db,
    '--- 8. 跨会话统计边界（每会话 active 秒 + 全局合计）---',
    `SELECT w.session_id,
            SUM(MAX(0, COALESCE(w.ended_at, w.last_seen_at, w.started_at) - w.started_at))/1000 AS total_s,
            SUM(CASE WHEN w.state = 'active'
                     THEN MAX(0, COALESCE(w.ended_at, w.last_seen_at, w.started_at) - w.started_at)
                     ELSE 0 END)/1000 AS active_s
       FROM lifelog_window_events w
      GROUP BY w.session_id ORDER BY w.started_at`
  )
  printRows(boundary, [
    { key: 'session_id', title: 'session' },
    { key: 'total_s', title: '总秒' },
    { key: 'active_s', title: 'active秒' }
  ])
  const total = db.prepare(`
    SELECT SUM(MAX(0, COALESCE(ended_at, last_seen_at, started_at) - started_at))/1000 AS total_s,
           SUM(CASE WHEN state = 'active'
                    THEN MAX(0, COALESCE(ended_at, last_seen_at, started_at) - started_at)
                    ELSE 0 END)/1000 AS active_s
      FROM lifelog_window_events
  `).get()
  console.log(`  合计：总 ${total.total_s}s，active ${total.active_s}s（= 各会话之和）`)

  // 旧表复用的关联演示：真实库里这两张表由浏览器采集器和状态存储维护，本模块只读不写。
  // 这里在临时库建最小结构并插入少量样本，只为展示「按会话时间区间 + 窗口标识」关联。
  db.exec(`
    CREATE TABLE IF NOT EXISTS lifelog_browser_visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, browser TEXT, hwnd INTEGER,
      window_title TEXT, url TEXT, domain TEXT
    );
    CREATE TABLE IF NOT EXISTS lifelog_state_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, state TEXT
    );
  `)
  db.prepare('INSERT INTO lifelog_browser_visits (ts, browser, hwnd, window_title, url, domain) VALUES (?, ?, ?, ?, ?, ?)')
    .run(T0 + 6 * MIN, 'chrome', 303, 'GitHub - demo', 'https://github.com/demo', 'github.com')
  for (const [offset, state] of [[10, 'locked'], [15, 'active'], [20, 'idle'], [44, 'active']]) {
    db.prepare('INSERT INTO lifelog_state_events (ts, state) VALUES (?, ?)').run(T0 + offset * MIN, state)
  }

  const oldTables = sql(
    db,
    '--- 9. 旧表与会话的关联（不重复存储，按时间区间归属）---',
    `SELECT s.session_id,
            (SELECT COUNT(*) FROM lifelog_browser_visits b
              WHERE b.ts >= s.started_at AND b.ts < COALESCE(s.ended_at, s.started_at + 1)) AS browser_rows,
            (SELECT COUNT(*) FROM lifelog_state_events e
              WHERE e.ts >= s.started_at AND e.ts < COALESCE(s.ended_at, s.started_at + 1)) AS state_rows
       FROM lifelog_sessions s ORDER BY s.started_at`
  )
  printRows(oldTables, [
    { key: 'session_id', title: 'session' },
    { key: 'browser_rows', title: '浏览器行' },
    { key: 'state_rows', title: '状态事件行' }
  ])

  const oldWindow = sql(
    db,
    '--- 9b. 再用 hwnd + 时间重叠定位到具体窗口 ---',
    `SELECT w.session_id, w.window_id, w.app, b.url
       FROM lifelog_window_events w
       JOIN lifelog_browser_visits b
         ON b.hwnd = w.window_id
        AND b.ts >= w.started_at
        AND b.ts < COALESCE(w.ended_at, w.last_seen_at, w.started_at) + 1
      ORDER BY b.ts`
  )
  printRows(oldWindow, [
    { key: 'session_id', title: 'session' },
    { key: 'window_id', title: 'hwnd' },
    { key: 'app', title: 'app' },
    { key: 'url', title: 'url' }
  ])

  const audit = stores.s3.audit()
  console.log('\n--- 10. 时间线自检 ---')
  console.log(`  区间重叠 ${audit.overlaps}，负时长 ${audit.negatives}，未收尾区间 ${audit.openWindows}，会话重叠 ${audit.sessionOverlaps}`)
  console.log(`  统计：会话 ${audit.sessions}，窗口 ${audit.windows}，上下文 ${audit.contexts}，文件 ${audit.files}，ok=${audit.ok}`)

  db.close()
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(dbPath + suffix, { force: true }) } catch (_) { /* ignore */ }
  }
  console.log('\n临时库已清理。')
}

main()
