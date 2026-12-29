'use strict'

// LifeLog 活动聚合测试（任务09-B）
// 运行（必须用 Electron 的 Node，系统 Node 与 better-sqlite3 ABI 不一致）：
//   $env:ELECTRON_RUN_AS_NODE='1'; & ".\node_modules\electron\dist\electron.exe" lifelog\tests\lifelog-aggregator.test.js
//
// 覆盖：日/周/月统计、锁屏/休眠/暂停扣除、跨会话与异常退出边界、采样中断排除、
//       同窗口长时间断档（09-A 切段后空档记为未观测）、
//       应用/网站/项目/文件统计、时间线合并与排序、观测/推测/未知标记、恒等式自检、
//       只读保证、缺表/空库容错。

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const Database = require('better-sqlite3')
const {
  createTempDb,
  seedSimulatedDay,
  seedSameWindowGap,
  makeAggregator,
  EXPECTED,
  T17,
  T16,
  T15,
  MIN
} = require('./aggregator-report')

const results = []
function test(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
    console.log(`PASS  ${name}`)
  } catch (e) {
    results.push({ name, ok: false, error: e })
    console.log(`FAIL  ${name}: ${e && e.message}`)
  }
}

function tableCounts(db) {
  const tables = [
    'lifelog_sessions',
    'lifelog_window_events',
    'lifelog_context_events',
    'lifelog_file_activities',
    'lifelog_state_events',
    'lifelog_browser_visits'
  ]
  const out = {}
  for (const name of tables) {
    try {
      out[name] = db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n
    } catch (e) {
      out[name] = null
    }
  }
  return out
}

function appMs(report, name) {
  const row = report.apps.find((a) => a.app === name)
  return row ? row.activeMs : -1
}

function projectMs(report, name) {
  const row = report.projects.find((p) => p.project === name)
  return row ? row.activeMs : -1
}

function main() {
  const { db, dbPath } = createTempDb()
  seedSimulatedDay(db)

  const agg = makeAggregator(db)
  const before = tableCounts(db)
  const day = agg.daily(T17(12, 0))
  const after = tableCounts(db)
  const t = day.totals

  test('只读：聚合前后各表行数完全一致', () => {
    assert.deepStrictEqual(after, before)
  })

  test('日统计总览：运行/活动/空闲/离开/未观测与手算一致', () => {
    assert.strictEqual(t.sessionMs, EXPECTED.day.sessionMs)
    assert.strictEqual(t.activeMs, EXPECTED.day.activeMs)
    assert.strictEqual(t.idleMs, EXPECTED.day.idleMs)
    assert.strictEqual(t.afkMs, EXPECTED.day.afkMs)
    assert.strictEqual(t.unobservedMs, EXPECTED.day.unobservedMs)
    assert.strictEqual(t.windowMs, EXPECTED.day.windowMs)
    assert.strictEqual(t.segments, EXPECTED.day.segments)
  })

  test('离开时长拆分：锁屏/休眠/暂停各自独立', () => {
    assert.strictEqual(t.lockedMs, EXPECTED.day.lockedMs)
    assert.strictEqual(t.sleepMs, EXPECTED.day.sleepMs)
    assert.strictEqual(t.pausedMs, EXPECTED.day.pausedMs)
    assert.strictEqual(t.lockedMs + t.sleepMs + t.pausedMs, t.afkMs)
  })

  test('跨会话边界：3 次会话，异常退出会话结束于最后观测 11:30', () => {
    assert.strictEqual(day.sessions.length, EXPECTED.day.sessions)
    const s2 = day.sessions.find((s) => s.sessionId === 'sim-1217-s2')
    assert.ok(s2, '缺少会话2')
    assert.strictEqual(s2.exitType, 'unclean-exit')
    assert.strictEqual(s2.endedAt, T17(11, 30))
    assert.strictEqual(s2.durationMs, 40 * MIN)
    // 10:30–10:50 与 11:30–13:30 的跨会话空档不计入运行时长
    const s1 = day.sessions.find((s) => s.sessionId === 'sim-1217-s1')
    const s3 = day.sessions.find((s) => s.sessionId === 'sim-1217-s3')
    assert.strictEqual(s1.durationMs, 90 * MIN)
    assert.strictEqual(s3.durationMs, 60 * MIN)
    assert.strictEqual(day.sessions.reduce((sum, s) => sum + s.durationMs, 0), t.sessionMs)
  })

  test('锁屏空档不计入窗口使用时长（会话1只有 70 分钟活动 + 5 分钟空闲）', () => {
    const s1 = day.sessions.find((s) => s.sessionId === 'sim-1217-s1')
    assert.strictEqual(s1.activeMs, 70 * MIN)
    assert.strictEqual(s1.idleMs, 5 * MIN)
    assert.strictEqual(s1.afkMs, 15 * MIN)
    assert.strictEqual(s1.unobservedMs, 0)
  })

  test('采样中断：识别 1 次 7 分钟空档，且不计入活动时长', () => {
    assert.strictEqual(t.sampleGaps.count, EXPECTED.day.sampleGaps.count)
    assert.strictEqual(t.sampleGaps.ms, EXPECTED.day.sampleGaps.ms)
    assert.strictEqual(t.unobservedMs, EXPECTED.day.unobservedMs)
    const s3 = day.sessions.find((s) => s.sessionId === 'sim-1217-s3')
    // 会话3：活动 10 + 13 + 10 + 10 = 43 分钟，休眠/暂停各 5 分钟，未观测 7 分钟
    assert.strictEqual(s3.activeMs, 43 * MIN)
    assert.strictEqual(s3.afkMs, 10 * MIN)
    assert.strictEqual(s3.unobservedMs, 7 * MIN)
  })

  test('应用使用：数值精确，且各应用之和等于有效活动时长', () => {
    for (const [app, ms] of Object.entries(EXPECTED.day.apps)) {
      assert.strictEqual(appMs(day, app), ms, `应用 ${app} 时长不符`)
    }
    const sum = day.apps.reduce((s, a) => s + a.activeMs, 0)
    assert.strictEqual(sum, t.activeMs)
    assert.ok(day.apps.every((a) => a.evidence === 'observed'))
    // 应用按时长降序
    for (let i = 1; i < day.apps.length; i += 1) {
      assert.ok(day.apps[i - 1].activeMs >= day.apps[i].activeMs)
    }
  })

  test('网站访问：停留时长按下一跳估算，隐私窗口被排除', () => {
    assert.strictEqual(day.sites.visits, 3)
    assert.strictEqual(day.sites.excluded.private, EXPECTED.day.excludedPrivate)
    const github = day.sites.rows.find((r) => r.domain === 'github.com')
    const docs = day.sites.rows.find((r) => r.domain === 'docs.github.com')
    assert.ok(github && docs)
    assert.strictEqual(github.visits, EXPECTED.day.sites['github.com'].visits)
    assert.strictEqual(github.activeMs, EXPECTED.day.sites['github.com'].ms)
    assert.strictEqual(docs.visits, EXPECTED.day.sites['docs.github.com'].visits)
    assert.strictEqual(docs.activeMs, EXPECTED.day.sites['docs.github.com'].ms)
    assert.ok(day.sites.rows.every((r) => r.evidence === 'inferred'))
    assert.ok(github.confidence === 'medium')
  })

  test('项目活动：上下文推测值精确，总和等于有效活动，保留置信度', () => {
    for (const [name, ms] of Object.entries(EXPECTED.day.projects)) {
      assert.strictEqual(projectMs(day, name), ms, `项目 ${name} 时长不符`)
    }
    const sum = day.projects.reduce((s, p) => s + p.activeMs, 0)
    assert.strictEqual(sum, t.activeMs)
    const demo = day.projects.find((p) => p.project === 'demo')
    assert.ok(demo.evidence === 'inferred')
    assert.strictEqual(demo.confidence, 'high')
    const unknown = day.projects.find((p) => p.project === '(未识别项目)')
    assert.strictEqual(unknown.evidence, 'unknown')
    // 分类统计同样来自上下文推测
    const coding = day.categories.find((c) => c.category === 'coding')
    assert.strictEqual(coding.activeMs, 83 * MIN)
  })

  test('文件变化：三态与置信度保留，窗口关联不伪造', () => {
    assert.strictEqual(day.files.total, EXPECTED.day.files.total)
    assert.strictEqual(day.files.events, EXPECTED.day.files.events)
    assert.strictEqual(day.files.byVerdict.user, EXPECTED.day.files.user)
    assert.strictEqual(day.files.byVerdict.background, EXPECTED.day.files.background)
    assert.strictEqual(day.files.byVerdict.unknown, EXPECTED.day.files.unknown)
    assert.strictEqual(day.files.linked, EXPECTED.day.files.linked)
    assert.strictEqual(day.files.evidence, 'observed')
    assert.strictEqual(day.files.attributionEvidence, 'inferred')
    assert.strictEqual(day.files.confidence.high, 4)
    assert.strictEqual(day.files.confidence.low, 2)
    const demo = day.files.byProject.find((p) => p.project === 'demo')
    assert.strictEqual(demo.total, 4)
  })

  test('时间线：14 段、按时间排序、无重叠、合并连续同类活动', () => {
    assert.strictEqual(day.timeline.length, EXPECTED.day.timeline)
    assert.strictEqual(day.checks.timelineSorted, true)
    for (let i = 1; i < day.timeline.length; i += 1) {
      assert.ok(day.timeline[i].start >= day.timeline[i - 1].end, `第 ${i} 段与上一段重叠`)
    }
    assert.strictEqual(day.timeline[0].start, T17(9, 0))
    assert.strictEqual(day.timeline[0].label, 'Code')
    assert.strictEqual(day.timeline[0].observedMs, 30 * MIN)
    assert.strictEqual(day.timeline[0].segments, 2, '两次标题变化应合并为一段')
    const kinds = day.timeline.map((b) => b.kind)
    assert.deepStrictEqual(kinds, [
      'active', 'active', 'afk', 'active', 'idle',
      'active', 'active',
      'active', 'unobserved', 'active', 'afk', 'active', 'afk', 'active'
    ])
    const sampleGapBlock = day.timeline.find((b) => b.kind === 'unobserved')
    assert.strictEqual(sampleGapBlock.observedMs, 7 * MIN)
    assert.strictEqual(sampleGapBlock.evidence, 'unknown')
    assert.strictEqual(day.timeline[day.timeline.length - 1].end, T17(14, 30))
    const timelineMs = day.timeline.reduce((s, b) => s + b.observedMs, 0)
    assert.strictEqual(timelineMs, t.sessionMs, '时间线覆盖时长应等于运行时长（空档单列为未观测）')
  })

  test('恒等式与自检：不重复累计、应用/项目求和一致', () => {
    assert.strictEqual(day.checks.identityOk, true)
    assert.strictEqual(day.checks.doubleCountFree, true)
    assert.strictEqual(day.checks.appSumMatchesActive, true)
    assert.strictEqual(day.checks.projectSumMatchesActive, true)
    assert.strictEqual(day.checks.overlapPairs, 0)
    assert.strictEqual(
      t.activeMs + t.idleMs + t.unknownMs + t.afkMs,
      t.sessionMs
    )
    // stateUnknownMs 是未观测时长的子集（状态表 unknown 且无窗口记录），不额外相加
    assert.ok(t.stateUnknownMs <= t.unobservedMs)
  })

  test('证据分级：观测/推测/未知都能在报告里查到', () => {
    assert.strictEqual(day.evidence.windowDurations, 'observed')
    assert.strictEqual(day.evidence.siteUsage, 'inferred')
    assert.strictEqual(day.evidence.projectUsage, 'inferred')
    assert.strictEqual(day.evidence.unobserved, 'unknown')
    assert.ok(day.apps.every((a) => a.confidence === 'high'))
    assert.ok(day.timeline.filter((b) => b.kind === 'active').every((b) => b.evidence === 'observed'))
  })

  test('周统计：同一周两天求和，按天拆分可用于核对', () => {
    const week = agg.weekly(T17(12, 0))
    assert.strictEqual(week.kind, 'week')
    assert.strictEqual(week.range.from, new Date(2026, 11, 14, 0, 0, 0).getTime())
    assert.strictEqual(week.range.to, new Date(2026, 11, 21, 0, 0, 0).getTime())
    assert.strictEqual(week.totals.activeMs, EXPECTED.week.activeMs)
    assert.strictEqual(week.byDay.length, EXPECTED.week.days)
    assert.strictEqual(week.byDay.reduce((s, d) => s + d.activeMs, 0), week.totals.activeMs)
    assert.deepStrictEqual(week.byDay.map((d) => d.date), ['2026-12-15', '2026-12-17'])
  })

  test('月统计：与周汇总一致，按天拆分求和一致', () => {
    const month = agg.monthly(T17(12, 0))
    assert.strictEqual(month.kind, 'month')
    assert.strictEqual(month.range.from, new Date(2026, 11, 1, 0, 0, 0).getTime())
    assert.strictEqual(month.totals.activeMs, EXPECTED.month.activeMs)
    assert.strictEqual(month.byDay.length, EXPECTED.month.days)
    assert.strictEqual(month.byDay.reduce((s, d) => s + d.activeMs, 0), month.totals.activeMs)
  })

  test('12-15 单日：短会话统计正确，不与 12-17 串数据', () => {
    const day15 = agg.daily(T15(12, 0))
    assert.strictEqual(day15.totals.activeMs, EXPECTED.day15.activeMs)
    assert.strictEqual(day15.totals.sessionMs, EXPECTED.day15.sessionMs)
    assert.strictEqual(day15.apps.length, 1)
    assert.strictEqual(day15.files.total, 0)
  })

  test('同窗口长时间断档：09-A 切段后，10 分钟空档记为未观测', () => {
    const gapDb = createTempDb()
    const seeded = seedSameWindowGap(gapDb.db)
    const gapAgg = makeAggregator(gapDb.db)
    const gapDay = gapAgg.daily(T16(12, 0))
    const gt = gapDay.totals

    // 会话 09:00–09:30 共 30 分钟，只有 20 分钟有采样
    assert.strictEqual(gt.sessionMs, 30 * MIN)
    assert.strictEqual(gt.activeMs, 20 * MIN)
    assert.strictEqual(gt.idleMs, 0)
    assert.strictEqual(gt.afkMs, 0)
    assert.strictEqual(gt.windowMs, 20 * MIN)
    // 窗口和标题都没变，也必须是两段，不能把断档并进活动时长
    assert.strictEqual(gt.segments, 2)
    assert.strictEqual(gt.unobservedMs, 10 * MIN)
    assert.strictEqual(gt.sampleGaps.count, 1)
    assert.strictEqual(gt.sampleGaps.ms, 10 * MIN)
    assert.deepStrictEqual(
      [gt.sampleGaps.gaps[0].start, gt.sampleGaps.gaps[0].end],
      [seeded.gapStart, seeded.gapEnd]
    )

    // 时间线：活动 → 未观测 → 活动，断档没有被 mergeGapMs 合并掉
    assert.deepStrictEqual(gapDay.timeline.map((b) => b.kind), ['active', 'unobserved', 'active'])
    assert.strictEqual(gapDay.timeline[1].start, seeded.gapStart)
    assert.strictEqual(gapDay.timeline[1].end, seeded.gapEnd)
    assert.strictEqual(gapDay.timeline[1].observedMs, 10 * MIN)
    assert.strictEqual(gapDay.timeline[1].evidence, 'unknown')
    assert.strictEqual(appMs(gapDay, 'Code'), 20 * MIN)
    assert.strictEqual(gapDay.checks.identityOk, true)

    gapDb.db.close()
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.rmSync(gapDb.dbPath + suffix, { force: true })
      } catch (e) {
        /* ignore */
      }
    }
  })

  test('可读文本包含关键口径，且不抛异常', () => {
    const text = agg.formatText(day)
    assert.ok(text.includes('有效活动'))
    assert.ok(text.includes('采样中断'))
    assert.ok(text.includes('规则推测'))
    assert.ok(text.includes('09:00:00–09:30:00'))
  })

  test('缺表/空库容错：返回零值报告并记录 warning，不抛异常', () => {
    const emptyPath = path.join(path.dirname(dbPath), `lifelog-agg-empty-${Date.now()}.db`)
    const empty = new Database(emptyPath)
    const emptyAgg = agg
    const report = new (require('../../electron/lifelog-aggregator').LifeLogAggregator)({
      getDb: () => empty,
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      now: () => require('./aggregator-report').SIM_NOW
    }).daily(T17(12, 0))
    assert.strictEqual(report.totals.sessionMs, 0)
    assert.strictEqual(report.totals.activeMs, 0)
    assert.ok(report.warnings.length > 0)
    assert.strictEqual(report.checks.identityOk, true)
    assert.ok(emptyAgg)
    empty.close()
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.rmSync(emptyPath + suffix, { force: true })
      } catch (e) {
        /* ignore */
      }
    }
  })

  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} 通过`)
  db.close()
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(dbPath + suffix, { force: true })
    } catch (e) {
      /* ignore */
    }
  }
  if (results.some((r) => !r.ok)) process.exitCode = 1
}

main()
