'use strict'

// LifeLog 数据持久化测试（任务09-A）
// 运行（必须用 Electron 的 Node，系统 Node 与 better-sqlite3 ABI 不一致）：
//   $env:ELECTRON_RUN_AS_NODE='1'; & ".\node_modules\electron\dist\electron.exe" lifelog\tests\lifelog-data-store.test.js
//
// 覆盖：建表/索引、窗口区间心跳、标题/窗口/context/状态变化收尾、锁屏空档不计时长、
//       批量事务、队列有界与失败重试、正常退出、异常退出恢复、3 次会话统计边界、
//       文件活动三态与窗口关联、历史查询、不阻塞采集、时间线自检。

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Database = require('better-sqlite3')
const { LifeLogDataStore, TABLES } = require('../../electron/lifelog-data-store')

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS  ${name}`)
  } catch (e) {
    results.push({ name, ok: false, error: e })
    console.log(`FAIL  ${name}: ${e && e.message}`)
  }
}

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const T0 = 1700000000000
const tmpFiles = []
let NOW = T0

function clock() {
  return NOW
}

function openDb() {
  const p = path.join(os.tmpdir(), `lifelog-data-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
  tmpFiles.push(p)
  const db = new Database(p)
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 5000')
  return db
}

function makeStore(getDb, extra = {}) {
  return new LifeLogDataStore({
    getDb,
    logger: quiet,
    now: clock,
    // 测试里手动 flush，不让定时器插手
    flushIntervalMs: 60000,
    appVersion: 'test',
    host: 'test-host',
    ...extra
  })
}

function ctx(app, extra = {}) {
  return {
    app,
    category: extra.category || 'coding',
    documentName: extra.documentName || 'a.js',
    projectName: extra.projectName || 'demo',
    filePath: extra.filePath || null,
    projectPath: extra.projectPath || 'D:\\demo',
    confidence: extra.confidence || 'high'
  }
}

function sample(ts, extra = {}) {
  return {
    timestamp: ts,
    app: extra.app === undefined ? 'Code' : extra.app,
    pid: extra.pid === undefined ? 100 : extra.pid,
    windowId: extra.windowId === undefined ? 1 : extra.windowId,
    title: extra.title === undefined ? 'a.js' : extra.title,
    url: extra.url === undefined ? null : extra.url,
    filePath: extra.filePath === undefined ? null : extra.filePath,
    projectPath: extra.projectPath === undefined ? null : extra.projectPath,
    idleSeconds: 0,
    state: extra.state || 'active',
    source: 'win-event:test',
    quality: 'high',
    context: extra.context === undefined ? ctx('Code') : extra.context
  }
}

function fileAct(ts, extra = {}) {
  return {
    ts,
    updatedAt: extra.updatedAt === undefined ? ts : extra.updatedAt,
    action: extra.action || 'change',
    filePath: extra.filePath || 'D:\\demo\\main.js',
    relativePath: 'main.js',
    fileName: 'main.js',
    ext: 'js',
    projectRoot: 'D:\\demo',
    projectName: 'demo',
    gitBranch: 'main',
    gitDirty: true,
    app: extra.app === undefined ? 'Code' : extra.app,
    appCategory: extra.appCategory === undefined ? 'coding' : extra.appCategory,
    userLikely: extra.userLikely === undefined ? true : extra.userLikely,
    confidence: extra.confidence || 'high',
    reason: extra.reason || 'foreground-editor',
    eventCount: extra.eventCount === undefined ? 2 : extra.eventCount
  }
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
}

function indexNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name)
}

async function main() {
  await test('4 张新表与索引齐全，且不重复创建浏览器/状态事件表', async () => {
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-SCHEMA', startedAt: T0 })
    store.start()
    store.flush()
    const tables = tableNames(db)
    for (const name of Object.values(TABLES)) assert.ok(tables.includes(name), `缺少表 ${name}`)
    assert.ok(!tables.includes('lifelog_browser_visits'), '不应重复创建浏览器表')
    assert.ok(!tables.includes('lifelog_state_events'), '不应重复创建状态事件表')
    const idx = indexNames(db)
    for (const name of [
      'idx_lifelog_sessions_started',
      'idx_lifelog_window_session_time',
      'idx_lifelog_window_started',
      'idx_lifelog_window_app',
      'idx_lifelog_window_hwnd',
      'idx_lifelog_context_session_ts',
      'idx_lifelog_context_project',
      'idx_lifelog_file_session_ts',
      'idx_lifelog_file_ts',
      'idx_lifelog_file_project',
      'idx_lifelog_file_user'
    ]) {
      assert.ok(idx.includes(name), `缺少索引 ${name}`)
    }
    const session = db.prepare('SELECT * FROM lifelog_sessions WHERE session_id = ?').get('S-SCHEMA')
    assert.equal(session.exit_type, 'running')
    assert.equal(session.started_at, T0)
  })

  await test('同一窗口持续采样只写一条区间，心跳延长有效观测时间', async () => {
    NOW = T0
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-HEARTBEAT', startedAt: T0 })
    store.start()
    store.recordSample(sample(T0))
    store.recordSample(sample(T0 + 1000))
    store.recordSample(sample(T0 + 2000))
    // 未 flush 前不落盘，采集侧调用不碰磁盘
    assert.equal(store.windowEvents({ from: T0 - 1, to: T0 + 10000 }).length, 0)
    store.flush()
    const rows = store.windowEvents({ from: T0 - 1, to: T0 + 10000 })
    assert.equal(rows.length, 1)
    assert.equal(rows[0].window_id, 1)
    assert.equal(rows[0].started_at, T0)
    assert.equal(rows[0].last_seen_at, T0 + 2000)
    assert.equal(rows[0].ended_at, T0 + 2000)
    assert.equal(rows[0].duration_ms, 2000)
    assert.equal(rows[0].end_reason, null)
    assert.equal(rows[0].observed, 1)
    assert.equal(store.contextEvents({ from: T0 - 1, to: T0 + 10000 }).length, 1)
    store.close('app-quit')
  })

  await test('采样断档：同窗口间隔超过阈值也切段，阈值可配置', async () => {
    NOW = T0
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-SAMPLE-GAP', startedAt: T0 })
    store.start()
    store.recordSample(sample(T0))
    store.recordSample(sample(T0 + 2000))
    // 间隔恰好 6000ms：没超过阈值，仍是同一段
    store.recordSample(sample(T0 + 8000))
    // 间隔 6001ms：窗口和标题都没变，也要切段，旧段结束于最后一次观测
    store.recordSample(sample(T0 + 14001))
    store.recordSample(sample(T0 + 16001))
    store.close('app-quit')

    const rows = store.windowEvents({ from: T0 - 1, to: T0 + 30000 }).slice().reverse()
    assert.equal(rows.length, 2)
    assert.equal(rows[0].started_at, T0)
    assert.equal(rows[0].ended_at, T0 + 8000)
    assert.equal(rows[0].duration_ms, 8000)
    assert.equal(rows[0].end_reason, 'sample-gap')
    // 8000~14001 的断档不归入任何一段
    assert.equal(rows[1].started_at, T0 + 14001)
    assert.equal(rows[1].ended_at, T0 + 16001)
    assert.equal(rows[1].duration_ms, 2000)
    assert.equal(rows[1].end_reason, 'shutdown')

    // 阈值可配置：改成 3000ms 后，3001ms 的空档同样会切段
    const db2 = openDb()
    const fast = makeStore(() => db2, {
      sessionId: 'S-SAMPLE-GAP-3S',
      startedAt: T0,
      sampleGapMs: 3000
    })
    fast.start()
    fast.recordSample(sample(T0))
    fast.recordSample(sample(T0 + 3000))
    fast.recordSample(sample(T0 + 6001))
    fast.flush()
    const fastRows = fast.windowEvents({ from: T0 - 1, to: T0 + 10000 }).slice().reverse()
    assert.equal(fastRows.length, 2)
    assert.equal(fastRows[0].started_at, T0)
    assert.equal(fastRows[0].ended_at, T0 + 3000)
    assert.equal(fastRows[0].end_reason, 'sample-gap')
    assert.equal(fastRows[1].started_at, T0 + 6001)
    fast.close('app-quit')
  })

  await test('标题变化、窗口切换、context 变化分别结束旧区间', async () => {
    NOW = T0 + 3000
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-SWITCH', startedAt: T0 })
    store.start()
    store.recordSample(sample(T0, { title: 'a.js' }))
    store.recordSample(sample(T0 + 1000, { title: 'a.js' }))
    // 标题变化
    store.recordSample(sample(T0 + 3000, { title: 'b.js', context: ctx('Code', { documentName: 'b.js' }) }))
    // 窗口切换（同标题，另一个窗口与进程）
    store.recordSample(sample(T0 + 4000, { title: 'b.js', windowId: 2, pid: 200, context: ctx('Code', { documentName: 'b.js' }) }))
    // context 变化（窗口/标题不变）
    NOW = T0 + 6000
    store.recordSample(sample(T0 + 6000, { title: 'b.js', windowId: 2, pid: 200, context: ctx('Code', { documentName: 'c.js', projectName: 'demo2' }) }))
    store.flush()
    const rows = store.windowEvents({ from: T0 - 1, to: T0 + 9000 }).slice().reverse()
    assert.equal(rows.length, 4)
    assert.equal(rows[0].end_reason, 'title-change')
    assert.equal(rows[0].ended_at, T0 + 1000)
    assert.equal(rows[1].end_reason, 'window-switch')
    assert.equal(rows[1].started_at, T0 + 3000)
    assert.equal(rows[1].ended_at, T0 + 3000)
    assert.equal(rows[2].end_reason, 'context-change')
    assert.equal(rows[2].started_at, T0 + 4000)
    assert.equal(rows[3].started_at, T0 + 6000)
    const ctxRows = store.contextEvents({ from: T0 - 1, to: T0 + 9000 })
    // 第一段、第二段（标题变化后）、第三段（context 变化）各写一条；同 context 的窗口切换不重复
    assert.equal(ctxRows.length, 3)
    store.close('app-quit')
  })

  await test('锁屏/休眠/暂停空档不计入使用时长，idle 单独统计', async () => {
    NOW = T0
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-GAP', startedAt: T0 })
    store.start()
    store.recordSample(sample(T0))
    store.recordSample(sample(T0 + 1000))
    // 锁屏：结束时间取最后一次观测，不是锁屏时刻，更不是恢复时刻
    NOW = T0 + 1600
    store.recordStateChange('locked')
    // 60 秒后恢复
    NOW = T0 + 61000
    store.recordStateChange('active')
    store.recordSample(sample(T0 + 61000))
    store.recordSample(sample(T0 + 62000))
    // 进入 idle：同样结束区间，idle 不计入 active 时长
    NOW = T0 + 63000
    store.recordStateChange('idle')
    store.recordSample(sample(T0 + 63000, { state: 'idle' }))
    store.recordSample(sample(T0 + 65000, { state: 'idle' }))
    store.flush()
    const usage = store.appUsage(T0, T0 + 120000)
    assert.equal(usage.rows.length, 1)
    const row = usage.rows[0]
    // active: 0~1000 + 61000~62000 = 2000ms；idle: 63000~65000 = 2000ms
    assert.equal(row.byState.active, 2000)
    assert.equal(row.byState.idle, 2000)
    assert.equal(row.activeMs, 2000)
    assert.equal(row.totalMs, 4000)
    assert.equal(usage.activeMs, 2000)
    // 锁屏 60 秒空档完全没被计入
    assert.equal(usage.totalMs, 4000)
    const summary = store.sessionSummary('S-GAP')
    assert.equal(summary.windows.totalMs, 4000)
    assert.equal(summary.windows.activeMs, 2000)
    store.close('app-quit')
  })

  await test('正常退出：冲刷队列、登记 clean-exit，区间结束时间不延伸到退出时刻', async () => {
    NOW = T0
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-CLEAN', startedAt: T0 })
    store.start()
    store.recordSample(sample(T0))
    store.recordSample(sample(T0 + 2000))
    NOW = T0 + 60000
    const res = store.close('app-quit')
    assert.equal(res.ok, true)
    assert.equal(res.flush.ok, true)
    assert.equal(store.stats().pending, 0)
    const session = db.prepare('SELECT * FROM lifelog_sessions WHERE session_id = ?').get('S-CLEAN')
    assert.equal(session.exit_type, 'clean-exit')
    assert.equal(session.ended_at, T0 + 60000)
    const win = db.prepare('SELECT * FROM lifelog_window_events WHERE session_id = ?').get('S-CLEAN')
    assert.equal(win.end_reason, 'shutdown')
    assert.equal(win.ended_at, T0 + 2000, '退出后的空档不得计入使用时长')
    assert.equal(win.duration_ms, 2000)
  })

  await test('3 次会话统计边界：异常退出按最后观测收尾，跨会话不重复计时', async () => {
    NOW = T0
    const db = openDb()

    // 会话 A：正常退出，有效时长 2000ms
    const a = makeStore(() => db, { sessionId: 'S-A', startedAt: T0 })
    a.start()
    a.recordSample(sample(T0))
    a.recordSample(sample(T0 + 1000))
    a.recordSample(sample(T0 + 2000))
    NOW = T0 + 3000
    assert.equal(a.close('app-quit').ok, true)

    // 会话 B：模拟异常退出（不调 close，进程被杀），最后观测 T0+22000
    NOW = T0 + 20000
    const b = makeStore(() => db, { sessionId: 'S-B', startedAt: T0 + 20000 })
    b.start()
    b.recordSample(sample(T0 + 20000))
    b.recordSample(sample(T0 + 21000))
    b.recordSample(sample(T0 + 22000))
    b.flush()
    assert.equal(b.stats().pending, 0)

    // 会话 C：启动时收尾 B，再正常退出
    NOW = T0 + 40000
    const c = makeStore(() => db, { sessionId: 'S-C', startedAt: T0 + 40000 })
    c.start()
    c.recordSample(sample(T0 + 40000))
    c.recordSample(sample(T0 + 41000))
    NOW = T0 + 42000
    assert.equal(c.close('app-quit').ok, true)

    const sessions = c.sessions(10)
    assert.equal(sessions.length, 3)
    const byId = Object.fromEntries(sessions.map((s) => [s.session_id, s]))
    assert.equal(byId['S-A'].exit_type, 'clean-exit')
    assert.equal(byId['S-B'].exit_type, 'unclean-exit')
    assert.equal(byId['S-C'].exit_type, 'clean-exit')
    // B 的结束时间取最后一条观测，不能延伸到 C 的启动时间
    assert.equal(byId['S-B'].ended_at, T0 + 22000)
    assert.ok(byId['S-B'].recovered_at >= T0 + 40000)

    const winB = db.prepare('SELECT * FROM lifelog_window_events WHERE session_id = ?').all('S-B')
    assert.equal(winB.length, 1)
    assert.equal(winB[0].end_reason, 'unclean-exit')
    assert.equal(winB[0].ended_at, T0 + 22000)
    assert.equal(winB[0].duration_ms, 2000)

    // 耗时：2s + 2s + 1s = 5s，两段 20 秒空档都不计入
    const total = c.appUsage(T0, T0 + 60000)
    assert.equal(total.totalMs, 5000)
    assert.equal(total.activeMs, 5000)
    const perA = c.appUsage(T0, T0 + 60000, 'S-A')
    const perB = c.appUsage(T0, T0 + 60000, 'S-B')
    const perC = c.appUsage(T0, T0 + 60000, 'S-C')
    assert.equal(perA.totalMs, 2000)
    assert.equal(perB.totalMs, 2000)
    assert.equal(perC.totalMs, 1000)
    assert.equal(perA.totalMs + perB.totalMs + perC.totalMs, total.totalMs)

    const audit = c.audit()
    assert.equal(audit.ok, true)
    assert.equal(audit.overlaps, 0)
    assert.equal(audit.negatives, 0)
    assert.equal(audit.sessionOverlaps, 0)
    assert.equal(audit.sessions, 3)
  })

  await test('文件活动保留 userLikely 三态，窗口关联只在观测区间内且应用一致时写入', async () => {
    NOW = T0 + 10000
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-FILE', startedAt: T0 + 10000 })
    store.start()
    store.recordSample(sample(T0 + 10000, { windowId: 7, title: 'main.js' }))
    store.recordSample(sample(T0 + 10500, { windowId: 7, title: 'main.js' }))
    // 1) 事件时间在观测区间内且应用一致 → 关联 window_id=7
    assert.equal(store.recordFileActivity(fileAct(T0 + 10200)).windowId, 7)
    // 2) 事件早于当前窗口开始 → 不关联
    assert.equal(store.recordFileActivity(fileAct(T0 + 9000, { userLikely: false, confidence: 'low', reason: 'foreground-browser' })).windowId, null)
    // 3) 没有窗口上下文 → userLikely=null，不关联
    assert.equal(store.recordFileActivity(fileAct(T0 + 10300, { app: null, appCategory: null, userLikely: null, confidence: 'low', reason: 'no-window-context' })).windowId, null)
    // 4) 应用对不上 → 不伪造关联
    assert.equal(store.recordFileActivity(fileAct(T0 + 10400, { app: 'chrome', userLikely: false, confidence: 'low', reason: 'foreground-browser' })).windowId, null)
    store.flush()
    const rows = store.fileActivities({ from: T0, to: T0 + 20000 })
    assert.equal(rows.length, 4)
    const byTs = Object.fromEntries(rows.map((r) => [r.ts, r]))
    assert.equal(byTs[T0 + 10200].window_id, 7)
    assert.equal(byTs[T0 + 10200].user_likely, 1)
    assert.equal(byTs[T0 + 10200].git_dirty, 1)
    assert.equal(byTs[T0 + 10200].event_count, 2)
    assert.equal(byTs[T0 + 9000].window_id, null)
    assert.equal(byTs[T0 + 9000].user_likely, 0)
    assert.equal(byTs[T0 + 10300].user_likely, null)
    assert.equal(byTs[T0 + 10400].window_id, null)
    const stats = store.fileActivityStats(T0, T0 + 20000)
    assert.equal(stats.total, 4)
    assert.equal(stats.linked, 1)
    const verdicts = Object.fromEntries(stats.rows.map((r) => [r.verdict, r.n]))
    assert.equal(verdicts.user, 1)
    assert.equal(verdicts.background, 2)
    assert.equal(verdicts.unknown, 1)
    store.close('app-quit')
  })

  await test('队列有界、失败重试且不抛错，接上数据库后补写成功', async () => {
    NOW = T0
    let handle = null
    const db = openDb()
    const store = makeStore(() => handle, { sessionId: 'S-QUEUE', startedAt: T0, maxQueue: 5 })
    store.start()
    for (let i = 0; i < 10; i += 1) {
      store.recordSample(sample(T0 + i * 1000, { title: `t${i}.js`, context: ctx('Code', { documentName: `t${i}.js` }) }))
    }
    const before = store.stats()
    assert.ok(before.dropped > 0, '队列满时应记录丢失条数')
    assert.ok(before.pending <= 5, '队列不得超过上限')
    assert.ok(before.errors > 0, '无库时冲刷失败应计数')
    // 接上数据库：保留在队列里的记录补写成功
    handle = db
    const res = store.flush()
    assert.equal(res.ok, true)
    assert.equal(store.stats().pending, 0)
    const rows = store.windowEvents({ from: T0 - 1, to: T0 + 20000 })
    assert.ok(rows.length > 0 && rows.length <= 5)
    const audit = store.audit()
    assert.equal(audit.negatives, 0)
  })

  await test('采集侧调用不阻塞：2000 次心跳采样耗时可控', async () => {
    NOW = T0
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-PERF', startedAt: T0 })
    store.start()
    store.recordSample(sample(T0))
    const t = Date.now()
    for (let i = 1; i <= 2000; i += 1) {
      NOW = T0 + i * 100
      store.recordSample(sample(NOW))
    }
    const cost = Date.now() - t
    assert.ok(cost < 1000, `2000 次采样耗时 ${cost}ms，超过 1000ms`)
    store.flush()
    const rows = store.windowEvents({ from: T0 - 1, to: T0 + 300000 })
    assert.equal(rows.length, 1)
    assert.equal(rows[0].duration_ms, 200000)
    // 写入延迟统计：flush 才真正落库
    assert.ok(store.stats().lastFlushAt != null)
    store.close('app-quit')
  })

  await test('历史查询：窗口/上下文/文件活动/会话汇总均可按时间段与会话检索', async () => {
    NOW = T0
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-QUERY', startedAt: T0 })
    store.start()
    store.recordSample(sample(T0, { title: 'x.js' }))
    store.recordSample(sample(T0 + 1000, { title: 'x.js' }))
    store.recordFileActivity(fileAct(T0 + 500))
    store.flush()
    assert.equal(store.windowEvents({ from: T0, to: T0 + 1500, sessionId: 'S-QUERY' }).length, 1)
    assert.equal(store.windowEvents({ from: T0 + 1200, to: T0 + 1500 }).length, 0)
    assert.equal(store.contextEvents({ from: T0, to: T0 + 1500, sessionId: 'S-QUERY' }).length, 1)
    assert.equal(store.fileActivities({ from: T0, to: T0 + 1500, sessionId: 'S-QUERY' }).length, 1)
    assert.equal(store.fileActivities({ from: T0, to: T0 + 1500, sessionId: 'S-OTHER' }).length, 0)
    const summary = store.sessionSummary('S-QUERY')
    assert.equal(summary.windows.segments, 1)
    assert.equal(summary.contexts, 1)
    assert.equal(summary.files, 1)
    assert.equal(store.sessionSummary('S-NOT-EXIST'), null)
    store.close('app-quit')
  })

  await test('关闭后重复 close 安全，关闭后不再接收新记录', async () => {
    NOW = T0
    const db = openDb()
    const store = makeStore(() => db, { sessionId: 'S-CLOSED', startedAt: T0 })
    store.start()
    store.recordSample(sample(T0))
    assert.equal(store.close('app-quit').ok, true)
    const again = store.close('app-quit')
    assert.equal(again.ok, true)
    assert.equal(again.already, true)
    assert.equal(store.recordSample(sample(T0 + 1000)).ok, false)
    assert.equal(store.recordFileActivity(fileAct(T0 + 1000)).ok, false)
  })

  await test('写库失败不得标记为完整保存：close 返回失败，会话仍是 running', async () => {
    NOW = T0
    const db = openDb()
    const dbFile = db.name
    const store = makeStore(() => db, { sessionId: 'S-FAIL', startedAt: T0 })
    store.start()
    store.recordSample(sample(T0))
    store.recordSample(sample(T0 + 1000))
    // 模拟磁盘/句柄故障：数据库关闭后队列无法落库
    db.close()
    const res = store.close('app-quit')
    assert.equal(res.ok, false, '写库失败时 close 必须返回失败')
    assert.ok(res.flush.pending > 0, '写库失败时未落库记录应留在队列并计数')
    assert.ok(store.stats().errors > 0, '写库失败应计入错误次数')
    // 重新打开库核对：会话没有被伪造成 clean-exit，也没有凭空出现窗口行
    const reopened = new Database(dbFile)
    const session = reopened.prepare('SELECT * FROM lifelog_sessions WHERE session_id = ?').get('S-FAIL')
    assert.equal(session.exit_type, 'running')
    assert.equal(session.ended_at, null)
    assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM lifelog_window_events').get().n, 0)
    reopened.close()
  })

  // ---------- 汇总 ----------
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  for (const f of failed) console.log(`  FAIL ${f.name}: ${f.error && f.error.stack ? f.error.stack : f.error}`)
  for (const p of tmpFiles) {
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(p + suffix, { force: true }) } catch (_) { /* ignore */ }
    }
  }
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error('测试运行异常:', e)
  process.exit(1)
})
