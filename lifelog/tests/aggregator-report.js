'use strict'

// LifeLog 活动聚合示例报告（任务09-B）
//
// 用 LifeLogDataStore 在独立临时库里造一份「完整一天」的活动数据（含 3 次会话、
// 锁屏/休眠/暂停、异常退出、采样中断、次日跨天），再用聚合模块输出：
//  1) 按日/周/月统计（JSON）
//  2) 可读中文文本（TXT）
// 运行（必须用 Electron 的 Node，系统 Node 与 better-sqlite3 ABI 不一致）：
//   $env:ELECTRON_RUN_AS_NODE='1'; & ".\node_modules\electron\dist\electron.exe" lifelog\tests\aggregator-report.js
//
// 说明：只使用临时库，不碰真实 inventory.db；不写任何业务表。

const fs = require('fs')
const os = require('os')
const path = require('path')
const Database = require('better-sqlite3')
const { LifeLogDataStore } = require('../../electron/lifelog-data-store')
const { LifeLogAggregator, formatDuration } = require('../../electron/lifelog-aggregator')

const MIN = 60 * 1000
const quiet = { info() {}, warn() {}, error() {}, debug() {} }

/** 模拟时钟：聚合时的“现在”设为 12-18 18:00，保证 12-17 是完整的一天 */
const SIM_NOW = new Date(2026, 11, 18, 18, 0, 0).getTime()
const T17 = (h, m) => new Date(2026, 11, 17, h, m, 0).getTime()
const T15 = (h, m) => new Date(2026, 11, 15, h, m, 0).getTime()
const T16 = (h, m) => new Date(2026, 11, 16, h, m, 0).getTime()

let NOW = 0

// ---------- 造数据所需的小工具 ----------

function makeStore(db, sessionId, startedAt) {
  return new LifeLogDataStore({
    getDb: () => db,
    logger: quiet,
    now: () => NOW,
    sessionId,
    startedAt,
    flushIntervalMs: 60000 // 由脚本/close 手动触发冲刷
  })
}

function codeOpts(title = 'main.js') {
  return {
    app: 'Code',
    windowId: 101,
    title,
    category: 'coding',
    projectName: 'demo',
    documentName: title,
    filePath: `D:\\code\\demo\\${title}`,
    projectPath: 'D:\\code\\demo',
    confidence: 'high'
  }
}

function sample(ts, opts = {}) {
  const app = opts.app || 'Code'
  return {
    timestamp: ts,
    app,
    pid: opts.pid || 100,
    windowId: opts.windowId === undefined ? 101 : opts.windowId,
    title: opts.title || 'main.js',
    url: null,
    filePath: opts.filePath || null,
    projectPath: opts.projectPath || null,
    idleSeconds: 0,
    state: opts.state || 'active',
    source: 'win-event:sim',
    quality: opts.quality || 'high',
    context: {
      app,
      category: opts.category || 'coding',
      documentName: opts.documentName || opts.title || 'main.js',
      projectName: opts.projectName === undefined ? 'demo' : opts.projectName,
      filePath: opts.filePath || null,
      projectPath: opts.projectPath === undefined ? 'D:\\code\\demo' : opts.projectPath,
      confidence: opts.confidence || 'high'
    }
  }
}

/**
 * 让某个窗口从 from 持续到 to：每 2 秒一次采样（与真实轮询一致）。
 * 不能只采首尾两点：09-A 会把超过 6000ms 的采样间隔判定为断档并切段。
 */
function hold(store, from, to, opts) {
  for (let ts = from; ts <= to; ts += 2000) {
    NOW = ts
    store.recordSample(sample(ts, opts))
  }
  NOW = to
}

function fileAct(ts, opts = {}) {
  return {
    ts,
    updatedAt: opts.updatedAt === undefined ? ts : opts.updatedAt,
    action: opts.action || 'change',
    filePath: opts.filePath || 'D:\\code\\demo\\main.js',
    relativePath: opts.relativePath || opts.fileName || 'main.js',
    fileName: opts.fileName || 'main.js',
    ext: opts.ext || 'js',
    projectRoot: opts.projectRoot === undefined ? 'D:\\code\\demo' : opts.projectRoot,
    projectName: opts.projectName === undefined ? 'demo' : opts.projectName,
    gitBranch: 'main',
    gitDirty: true,
    app: opts.app === undefined ? 'Code' : opts.app,
    appCategory: opts.appCategory === undefined ? 'coding' : opts.appCategory,
    userLikely: opts.userLikely === undefined ? true : opts.userLikely,
    confidence: opts.confidence || 'high',
    reason: opts.reason || 'foreground-editor',
    eventCount: opts.eventCount === undefined ? 1 : opts.eventCount
  }
}

function insertStateEvents(db, rows) {
  const stmt = db.prepare(
    `INSERT INTO lifelog_state_events (ts, state, state_since, away_since, idle_seconds, source, previous_state, created_at)
     VALUES (?, ?, ?, NULL, 0, ?, NULL, ?)`
  )
  const tx = db.transaction(() => {
    for (const [ts, state, source] of rows) stmt.run(ts, state, ts, source || 'power-monitor:poll', ts)
  })
  tx()
}

function insertVisits(db, rows) {
  const stmt = db.prepare(
    `INSERT INTO lifelog_browser_visits
       (ts, browser, hwnd, pid, window_title, page_title, url, domain, scheme, source, status, reason, private, created_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 'https', 'cdp', ?, NULL, ?, ?)`
  )
  const tx = db.transaction(() => {
    for (const [ts, browser, hwnd, windowTitle, pageTitle, url, domain, status, isPrivate] of rows) {
      stmt.run(ts, browser, hwnd, windowTitle, pageTitle, url, domain, status, isPrivate, ts)
    }
  })
  tx()
}

/** 手算的期望值（测试与报告共用，避免两边各写一份） */
const EXPECTED = {
  day: {
    sessionMs: 190 * MIN,
    activeMs: 153 * MIN,
    idleMs: 5 * MIN,
    lockedMs: 15 * MIN,
    sleepMs: 5 * MIN,
    pausedMs: 5 * MIN,
    afkMs: 25 * MIN,
    unobservedMs: 7 * MIN,
    windowMs: 158 * MIN,
    segments: 11,
    sampleGaps: { count: 1, ms: 7 * MIN },
    apps: {
      Code: 83 * MIN,
      chrome: 20 * MIN,
      EXCEL: 30 * MIN,
      WindowsTerminal: 10 * MIN,
      Word: 10 * MIN
    },
    sites: {
      'github.com': { visits: 2, ms: 11 * MIN },
      'docs.github.com': { visits: 1, ms: 4 * MIN }
    },
    excludedPrivate: 1,
    projects: {
      demo: 83 * MIN,
      report: 10 * MIN,
      '(未识别项目)': 60 * MIN
    },
    files: { total: 6, events: 9, user: 4, background: 1, unknown: 1, linked: 4 },
    timeline: 14,
    sessions: 3
  },
  day15: { activeMs: 20 * MIN, sessionMs: 20 * MIN },
  week: { activeMs: 173 * MIN, days: 2 },
  month: { activeMs: 173 * MIN, days: 2 }
}

// ---------- 临时库与完整一天的模拟数据 ----------

function createTempDb() {
  const dbPath = path.join(os.tmpdir(), `lifelog-agg-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 5000')
  // 旧表在真实库里由各自模块创建；报告里建最小结构，只为演示“复用旧表、不重复存储”
  db.exec(`
    CREATE TABLE IF NOT EXISTS lifelog_state_events (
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
    CREATE INDEX IF NOT EXISTS idx_sim_state_ts ON lifelog_state_events(ts);
    CREATE TABLE IF NOT EXISTS lifelog_browser_visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      browser TEXT,
      hwnd INTEGER,
      pid INTEGER,
      window_title TEXT,
      page_title TEXT,
      url TEXT,
      domain TEXT,
      scheme TEXT,
      source TEXT,
      status TEXT,
      reason TEXT,
      private INTEGER NOT NULL DEFAULT 0,
      probe_ok INTEGER,
      probe_ms INTEGER,
      probe_via TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sim_browser_ts ON lifelog_browser_visits(ts);
  `)
  return { db, dbPath }
}

/**
 * 造一天的数据：
 *  会话1 09:00–10:30（正常退出）：Code 09:00–09:30（含一次标题变化）、Chrome 09:30–09:40、
 *         锁屏 09:40–09:55（不计时长）、Code 09:55–10:25、空闲 10:25–10:30
 *  会话2 10:50–11:30（异常退出，结束时间取最后观测 11:30）：Excel 10:50–11:20、终端 11:20–11:30
 *  会话3 13:30–14:30（正常退出）：Code 13:30–13:40、采样中断 13:40–13:47、Code 13:47–14:00（同窗口同标题，靠断档切段）、
 *         休眠 14:00–14:05、Word 14:05–14:15、暂停 14:15–14:20、Chrome 14:20–14:30
 *  另在 12-15 造一段 20 分钟短会话，用于验证周/月汇总。
 */
function seedSimulatedDay(db) {
  // ---------- 12-15 短会话 ----------
  NOW = T15(9, 0)
  const s1215 = makeStore(db, 'sim-1215-s1', NOW)
  s1215.start()
  hold(s1215, T15(9, 0), T15(9, 20), codeOpts('main.js'))
  NOW = T15(9, 20)
  s1215.close('app-quit')

  // ---------- 12-17 会话 1 ----------
  NOW = T17(9, 0)
  const s1 = makeStore(db, 'sim-1217-s1', NOW)
  s1.start()

  hold(s1, T17(9, 0), T17(9, 10), codeOpts('main.js'))
  NOW = T17(9, 10)
  s1.recordFileActivity(fileAct(T17(9, 10), { fileName: 'main.js', eventCount: 2 }))

  hold(s1, T17(9, 10), T17(9, 30), codeOpts('util.js'))
  NOW = T17(9, 30)
  s1.recordFileActivity(fileAct(T17(9, 20), { fileName: 'util.js', eventCount: 1 }))

  const chromeA = {
    app: 'chrome',
    windowId: 303,
    title: 'GitHub - demo',
    category: 'browsing',
    documentName: 'GitHub - demo',
    projectName: null,
    projectPath: null,
    confidence: 'medium'
  }
  hold(s1, T17(9, 30), T17(9, 40), chromeA)

  // 锁屏：采集暂停，这段 15 分钟不得计入使用时长
  NOW = T17(9, 40)
  s1.recordStateChange('locked')
  s1.recordFileActivity(fileAct(T17(9, 42), {
    filePath: 'D:\\code\\demo\\dist\\bundle.js',
    relativePath: 'dist\\bundle.js',
    fileName: 'bundle.js',
    userLikely: false,
    confidence: 'low',
    reason: 'user-away',
    eventCount: 3
  }))

  NOW = T17(9, 55)
  s1.recordStateChange('active')
  hold(s1, T17(9, 55), T17(10, 25), codeOpts('main.js'))
  NOW = T17(10, 25)
  s1.recordFileActivity(fileAct(T17(10, 0), { fileName: 'style.css', eventCount: 1 }))

  NOW = T17(10, 25)
  s1.recordStateChange('idle')
  hold(s1, T17(10, 25), T17(10, 30), { ...chromeA, state: 'idle' })
  NOW = T17(10, 30)
  s1.close('app-quit')

  // ---------- 12-17 会话 2：模拟进程被杀（不调用 close） ----------
  NOW = T17(10, 50)
  const s2 = makeStore(db, 'sim-1217-s2', NOW)
  s2.start()
  const excel = {
    app: 'EXCEL',
    windowId: 202,
    title: '报表.xlsx - Excel',
    category: 'office',
    documentName: '报表.xlsx',
    projectName: null,
    projectPath: null,
    filePath: 'D:\\work\\报表.xlsx',
    confidence: 'high'
  }
  hold(s2, T17(10, 50), T17(11, 20), excel)
  NOW = T17(11, 20)
  s2.recordFileActivity(fileAct(T17(10, 55), {
    filePath: 'D:\\work\\报表.xlsx',
    relativePath: '报表.xlsx',
    fileName: '报表.xlsx',
    ext: 'xlsx',
    projectRoot: 'D:\\work',
    projectName: null,
    app: 'EXCEL',
    appCategory: 'office',
    eventCount: 1
  }))

  const terminal = {
    app: 'WindowsTerminal',
    windowId: 404,
    title: 'powershell',
    category: 'terminal',
    documentName: 'powershell',
    projectName: null,
    projectPath: null,
    confidence: 'high'
  }
  hold(s2, T17(11, 20), T17(11, 30), terminal)
  NOW = T17(11, 30)
  s2.recordFileActivity(fileAct(T17(11, 25), {
    filePath: 'D:\\code\\demo\\cache.tmp',
    relativePath: 'cache.tmp',
    fileName: 'cache.tmp',
    ext: 'tmp',
    projectName: null,
    app: null,
    appCategory: null,
    userLikely: null,
    confidence: 'low',
    reason: 'no-window-context',
    eventCount: 1
  }))
  s2.flush()
  // 不 close：下次启动时由 09-A 的恢复逻辑收尾（结束时间 = 最后观测 11:30）

  // ---------- 12-17 会话 3：13:30 启动，14:30 正常退出 ----------
  NOW = T17(13, 30)
  const s3 = makeStore(db, 'sim-1217-s3', NOW)
  s3.start()
  hold(s3, T17(13, 30), T17(13, 40), codeOpts('main.js'))
  // 采样中断 7 分钟：窗口和标题都没变，09-A 靠采样断档切段，空档不并入
  hold(s3, T17(13, 47), T17(14, 0), codeOpts('main.js'))

  NOW = T17(14, 0)
  s3.recordStateChange('sleep')
  NOW = T17(14, 5)
  s3.recordStateChange('active')
  hold(s3, T17(14, 5), T17(14, 15), {
    app: 'Word',
    windowId: 606,
    title: '周报.docx - Word',
    category: 'office',
    documentName: '周报.docx',
    projectName: 'report',
    projectPath: 'D:\\work\\report',
    confidence: 'medium'
  })

  NOW = T17(14, 15)
  s3.recordStateChange('paused')
  NOW = T17(14, 20)
  s3.recordStateChange('active')
  hold(s3, T17(14, 20), T17(14, 30), {
    app: 'chrome',
    windowId: 505,
    title: 'GitHub - demo',
    category: 'browsing',
    documentName: 'GitHub - demo',
    projectName: null,
    projectPath: null,
    confidence: 'medium'
  })
  NOW = T17(14, 30)
  s3.close('app-quit')

  // ---------- 旧表：状态事件 + 浏览器访问（复用，不重复存储） ----------
  insertStateEvents(db, [
    [T15(9, 0), 'active', 'power-monitor:startup'],
    [T17(9, 0), 'active', 'power-monitor:startup'],
    [T17(9, 40), 'locked', 'power-monitor:lock'],
    [T17(9, 55), 'active', 'power-monitor:unlock'],
    [T17(10, 25), 'idle', 'power-monitor:poll'],
    [T17(10, 50), 'active', 'power-monitor:resume'],
    [T17(13, 30), 'active', 'power-monitor:startup'],
    [T17(14, 0), 'sleep', 'power-monitor:suspend'],
    [T17(14, 5), 'active', 'power-monitor:resume'],
    [T17(14, 15), 'paused', 'lifecycle:paused'],
    [T17(14, 20), 'active', 'power-monitor:resume']
  ])

  insertVisits(db, [
    [T17(9, 32), 'chrome', 303, 'GitHub - demo', 'GitHub - demo', 'https://github.com/demo', 'github.com', 'ok', 0],
    [T17(9, 35), 'chrome', 303, '无痕窗口', '无痕窗口', null, null, 'private-window', 1],
    [T17(9, 36), 'chrome', 303, 'GitHub Docs', 'GitHub Docs', 'https://docs.github.com/', 'docs.github.com', 'ok', 0],
    [T17(14, 22), 'chrome', 505, 'GitHub - demo', 'GitHub - demo', 'https://github.com/demo', 'github.com', 'ok', 0]
  ])

  return { s1, s2, s3, s1215 }
}

/**
 * 同窗口、同标题的长时间断档（12-16，独立临时库使用）：
 * 09:00–09:10 与 09:20–09:30 都是 Code / main.js，中间 10 分钟完全没有采样。
 * 09-A 应按采样断档切成两段，09-B 应把空档记为未观测（不计入活动或空闲）。
 */
function seedSameWindowGap(db) {
  NOW = T16(9, 0)
  const store = makeStore(db, 'sim-1216-gap', NOW)
  store.start()
  hold(store, T16(9, 0), T16(9, 10), codeOpts('main.js'))
  hold(store, T16(9, 20), T16(9, 30), codeOpts('main.js'))
  NOW = T16(9, 30)
  store.close('app-quit')
  return {
    store,
    start: T16(9, 0),
    gapStart: T16(9, 10),
    gapEnd: T16(9, 20),
    end: T16(9, 30)
  }
}

// ---------- 报告输出 ----------

function makeAggregator(db) {
  return new LifeLogAggregator({ getDb: () => db, logger: quiet, now: () => SIM_NOW })
}

function writeReport(dir, name, report, text) {
  const jsonPath = path.join(dir, `${name}.json`)
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  const textPath = path.join(dir, `${name}.txt`)
  fs.writeFileSync(textPath, `${text}\n`, 'utf8')
  return { jsonPath, textPath }
}

function main() {
  const { db, dbPath } = createTempDb()
  const seeded = seedSimulatedDay(db)
  const agg = makeAggregator(db)
  const outDir = path.join(__dirname, 'logs')
  fs.mkdirSync(outDir, { recursive: true })

  const day = agg.daily(T17(12, 0))
  const dayText = agg.formatText(day)
  const dayFiles = writeReport(outDir, 'aggregator-day-2026-12-17', day, dayText)

  const day15 = agg.daily(T15(12, 0))
  const day15Files = writeReport(outDir, 'aggregator-day-2026-12-15', day15, agg.formatText(day15))

  const week = agg.weekly(T17(12, 0))
  const weekFiles = writeReport(outDir, 'aggregator-week-2026-12-14', week, agg.formatText(week))

  const month = agg.monthly(T17(12, 0))
  const monthFiles = writeReport(outDir, 'aggregator-month-2026-12', month, agg.formatText(month))

  console.log('=== LifeLog 活动聚合示例（任务09-B）===')
  console.log(`独立测试库：${dbPath}`)
  console.log(`模拟会话：${seeded.s1.sessionId} / ${seeded.s2.sessionId} / ${seeded.s3.sessionId} / ${seeded.s1215.sessionId}`)
  console.log('')
  console.log(dayText)
  console.log('')
  console.log('=== 周/月汇总（均来自同一份数据，跨会话/跨天边界已裁剪）===')
  console.log(`周 ${week.label}：活动 ${formatDuration(week.totals.activeMs)}，运行 ${formatDuration(week.totals.sessionMs)}，有数据的天数 ${week.byDay.length}`)
  for (const d of week.byDay) {
    console.log(`  ${d.date}  活动 ${formatDuration(d.activeMs)} / 空闲 ${formatDuration(d.idleMs)} / 离开 ${formatDuration(d.afkMs)} / 文件 ${d.files} / 访问 ${d.visits}`)
  }
  console.log(`月 ${month.label}：活动 ${formatDuration(month.totals.activeMs)}，运行 ${formatDuration(month.totals.sessionMs)}，有数据的天数 ${month.byDay.length}`)
  console.log(`12-15 单日：活动 ${formatDuration(day15.totals.activeMs)}`)
  console.log('')
  console.log('输出文件：')
  for (const f of [dayFiles, day15Files, weekFiles, monthFiles]) {
    console.log(`  ${f.jsonPath}`)
    console.log(`  ${f.textPath}`)
  }

  db.close()
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(dbPath + suffix, { force: true })
    } catch (e) {
      /* 临时文件清理失败不影响结论 */
    }
  }
}

if (require.main === module) main()

module.exports = {
  createTempDb,
  seedSimulatedDay,
  seedSameWindowGap,
  makeAggregator,
  EXPECTED,
  SIM_NOW,
  T17,
  T16,
  T15,
  MIN
}
