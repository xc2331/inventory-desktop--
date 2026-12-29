'use strict'

// LifeLog AI 总结确认与保存测试（任务10-B）
// 运行（必须用 Electron 的 Node）：
//   $env:ELECTRON_RUN_AS_NODE='1'; & ".\node_modules\electron\dist\electron.exe" lifelog\tests\lifelog-summary-service.test.js
//
// 覆盖：草稿只在内存、人工编辑、确认落库、版本递增、重新生成不覆盖已确认、
//       历史查询、软删除、数字不一致标记待确认、重复确认保护。

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const {
  createTempDb,
  seedSimulatedDay,
  T17
} = require('./aggregator-report')
const { LifeLogSummaryService } = require('../../electron/lifelog-summary-service')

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

const NARRATIVE = {
  headline: '主要在 demo 项目编码，并处理报表与资料浏览。',
  mainWork: [
    { text: '在代码编辑器中处理 demo 项目', evidence: 'observed' },
    { text: '用表格软件整理报表', evidence: 'observed' }
  ],
  projects: [
    { project: 'demo', progress: '有持续编辑活动，具体任务无法确认', evidence: 'inferred' }
  ],
  timeDistribution: '上午以编码为主，午后有一段无采样空档，之后转向文档与浏览。',
  uncertainties: ['存在无采样记录的时间，无法判断当时活动'],
  suggestions: ['补采断档时段']
}

const OK = { ok: true, text: JSON.stringify(NARRATIVE), model: 'mock-model', providerId: 'mock-provider' }

function mockChat(texts) {
  let i = 0
  const state = { calls: 0 }
  state.chat = async () => {
    const text = texts[Math.min(i, texts.length - 1)]
    i += 1
    state.calls = i
    return { ...OK, text }
  }
  return state
}

function rogueChat() {
  return mockChat([
    JSON.stringify({
      ...NARRATIVE,
      timeDistribution: '有效活动 9 小时。'
    })
  ])
}

function cleanup(tmp) {
  tmp.db.close()
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(tmp.dbPath + suffix, { force: true })
    } catch (e) {
      /* ignore */
    }
  }
}

async function main() {
  const tmp = createTempDb()
  seedSimulatedDay(tmp.db)
  let clock = T17(15, 0)
  const service = new LifeLogSummaryService({
    getDb: () => tmp.db,
    chat: mockChat([JSON.stringify(NARRATIVE)]).chat,
    summaryOptions: { retryDelayMs: 0 },
    now: () => {
      clock += 1000
      return clock
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} }
  })
  service.init()

  const day = T17(12, 0)
  let v1 = null
  let v1Text = ''

  await test('生成草稿：只存在内存，数据库 0 条', async () => {
    const res = await service.generateForPeriod({ kind: 'day', anchor: day })
    assert.strictEqual(res.ok, true, res.error)
    assert.ok(res.draftId.startsWith('draft-'))
    assert.strictEqual(res.draft.status, 'draft')
    assert.strictEqual(res.draft.confirmed, false)
    assert.strictEqual(service.store.count(), 0)
    const drafts = service.listDrafts()
    assert.strictEqual(drafts.drafts.length, 1)
    assert.strictEqual(drafts.drafts[0].label, '2026-12-17')
    const detail = service.getDraft(res.draftId)
    assert.strictEqual(detail.ok, true)
    assert.ok(detail.bodyText.includes('2小时33分'))
    v1 = res
  })

  await test('人工编辑：正文可改，统计快照不可改', async () => {
    const beforeStats = JSON.stringify(service.getDraft(v1.draftId).draft.stats)
    const res = service.edit(v1.draftId, {
      headline: '编辑后的标题：专注 demo 项目',
      uncertainties: ['人工确认：午后空档原因未知']
    })
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(res.draft.summary.headline, '编辑后的标题：专注 demo 项目')
    assert.strictEqual(res.draft.edited, true)
    assert.ok(res.bodyText.includes('编辑后的标题：专注 demo 项目'))
    assert.strictEqual(JSON.stringify(res.draft.stats), beforeStats)
  })

  await test('编辑时写了不一致的数字：标记待确认', async () => {
    const res = service.edit(v1.draftId, {
      timeDistribution: '有效活动 9 小时，全部在编码。'
    })
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(res.draft.needsReview, true)
    assert.strictEqual(res.draft.checks.numberConsistent, false)
    assert.ok(res.draft.reviewReasons.length > 0)
    // 改回不带数字的描述，恢复通过
    const fixed = service.edit(v1.draftId, {
      timeDistribution: '上午以编码为主，午后有一段无采样空档。'
    })
    assert.strictEqual(fixed.draft.needsReview, false)
    assert.strictEqual(fixed.draft.checks.numberConsistent, true)
  })

  await test('确认保存：写入数据库、版本 1、字段完整、草稿移除', async () => {
    const draftBefore = service.getDraft(v1.draftId).draft
    const res = service.confirm(v1.draftId, { confirmedBy: 'tester' })
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(res.saved.version, 1)
    assert.strictEqual(service.store.count(), 1)
    assert.strictEqual(service.getDraft(v1.draftId).ok, false)

    const row = service.get(res.saved.id)
    assert.strictEqual(row.ok, true)
    assert.strictEqual(row.row.periodType, 'day')
    assert.strictEqual(row.row.periodLabel, '2026-12-17')
    assert.strictEqual(row.row.version, 1)
    assert.strictEqual(row.row.confirmedBy, 'tester')
    assert.ok(row.row.confirmedAt > 0)
    assert.strictEqual(row.row.model.model, 'mock-model')
    assert.strictEqual(row.row.stats.activeMs, draftBefore.stats.activeMs)
    assert.strictEqual(row.row.body.headline, '编辑后的标题：专注 demo 项目')
    assert.ok(row.row.bodyText.includes('编辑后的标题：专注 demo 项目'))
    assert.strictEqual(row.row.schemaVersion, 1)
    v1 = { ...v1, saved: res.saved, row: row.row }
    v1Text = row.row.bodyText
  })

  await test('重复确认同一草稿：返回失败，不产生第二条记录', async () => {
    const res = service.confirm(v1.draftId, { confirmedBy: 'tester' })
    assert.strictEqual(res.ok, false)
    assert.ok(res.error.includes('不存在'))
    assert.strictEqual(service.store.count(), 1)
  })

  let draft2 = null

  await test('重新生成未确认草稿：不写库，已确认记录不变', async () => {
    draft2 = await service.generateForPeriod({ kind: 'day', anchor: day })
    assert.strictEqual(draft2.ok, true)
    const regen = await service.regenerate(draft2.draftId)
    assert.strictEqual(regen.ok, true, regen.error)
    assert.notStrictEqual(regen.draftId, draft2.draftId)
    assert.strictEqual(service.store.count(), 1)
    assert.strictEqual(service.get(v1.saved.id).row.bodyText, v1Text)
    draft2 = regen
  })

  await test('再次确认：版本递增到 2，旧版本保留可查', async () => {
    const res = service.confirm(draft2.draftId, { confirmedBy: 'tester' })
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(res.saved.version, 2)
    assert.strictEqual(service.store.count(), 2)

    const oldRow = service.get(v1.saved.id)
    assert.strictEqual(oldRow.ok, true)
    assert.strictEqual(oldRow.row.version, 1)
    assert.strictEqual(oldRow.row.bodyText, v1Text)

    const latest = service.store.latestConfirmed('day', '2026-12-17')
    assert.strictEqual(latest.version, 2)
    assert.strictEqual(latest.id, res.saved.id)
  })

  await test('历史查询：按确认时间倒序，可按周期过滤', async () => {
    const all = service.history()
    assert.strictEqual(all.ok, true)
    assert.strictEqual(all.rows.length, 2)
    assert.strictEqual(all.rows[0].version, 2)
    assert.strictEqual(all.rows[1].version, 1)

    const filtered = service.history({ periodType: 'day', periodLabel: '2026-12-17' })
    assert.strictEqual(filtered.rows.length, 2)
    const other = service.history({ periodType: 'week' })
    assert.strictEqual(other.rows.length, 0)
  })

  await test('删除：软删除后历史不可见，审计数据仍保留', async () => {
    const res = service.remove(v1.saved.id)
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(service.store.count(), 1)
    assert.strictEqual(service.store.count({ includeDeleted: true }), 2)
    assert.strictEqual(service.get(v1.saved.id).ok, false)
    assert.strictEqual(service.history().rows.length, 1)
    const again = service.remove(v1.saved.id)
    assert.strictEqual(again.ok, false)
  })

  await test('数字校验不通过：草稿标记待确认，确认后记录保留校验信息', async () => {
    const tmp2 = createTempDb()
    seedSimulatedDay(tmp2.db)
    let clock2 = T17(15, 0)
    const service2 = new LifeLogSummaryService({
      getDb: () => tmp2.db,
      chat: rogueChat().chat,
      summaryOptions: { retries: 0, retryDelayMs: 0 },
      now: () => {
        clock2 += 1000
        return clock2
      },
      logger: { info() {}, warn() {}, error() {}, debug() {} }
    })
    service2.init()

    const res = await service2.generateForPeriod({ kind: 'day', anchor: day })
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(res.draft.needsReview, true)
    assert.strictEqual(res.draft.checks.numberConsistent, false)
    assert.ok(res.warning.includes('待确认'))
    assert.strictEqual(service2.store.count(), 0)

    const confirmed = service2.confirm(res.draftId, { confirmedBy: 'reviewer' })
    assert.strictEqual(confirmed.ok, true, confirmed.error)
    const row = service2.get(confirmed.saved.id).row
    assert.strictEqual(row.needsReview, true)
    assert.strictEqual(row.validation.numberConsistent, false)
    assert.ok(row.validation.reviewReasons.length > 0)
    assert.strictEqual(row.bodyText.includes('2小时33分'), true)
    cleanup(tmp2)
  })

  await test('IPC 通道：preload 暴露的每个接口都在主进程注册', async () => {
    const preloadSrc = fs.readFileSync(path.join(__dirname, '../../electron/preload.js'), 'utf8')
    const mainSrc = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8')
    assert.ok(preloadSrc.includes('lifelogSummary:'))
    const channels = [...preloadSrc.matchAll(/invoke\('(lifelog:summary:[^']+)'/g)].map((m) => m[1])
    assert.ok(channels.length >= 9, `preload 通道数量异常：${channels.length}`)
    for (const channel of channels) {
      assert.ok(mainSrc.includes(`'${channel}'`), `主进程未注册 IPC 通道 ${channel}`)
    }
  })

  cleanup(tmp)

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) {
    for (const f of failed) {
      console.log(`  FAIL ${f.name}: ${f.error && f.error.stack ? f.error.stack : f.error}`)
    }
    process.exitCode = 1
  }
}

main().catch((e) => {
  console.error('测试运行异常:', e)
  process.exit(1)
})
