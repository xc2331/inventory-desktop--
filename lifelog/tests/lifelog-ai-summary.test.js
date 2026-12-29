'use strict'

// LifeLog AI 活动总结测试（任务10-A）
// 运行（必须用 Electron 的 Node，系统 Node 与 better-sqlite3 ABI 不一致）：
//   $env:ELECTRON_RUN_AS_NODE='1'; & ".\node_modules\electron\dist\electron.exe" lifelog\tests\lifelog-ai-summary.test.js
//
// 覆盖：提示词只含聚合数据、日/周/月输入、统计直接引用 09-B、
//       JSON 解析失败重试、超时重试、4xx 不重试、重试耗尽、空数据处理、
//       草稿态不落库、可读文本。
// 若本机 settings.json 有可用供应商，最后执行一次真实模型调用并输出日报示例。

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const {
  createTempDb,
  seedSimulatedDay,
  makeAggregator,
  T17,
  MIN
} = require('./aggregator-report')
const {
  generateActivitySummary,
  buildSummaryPrompt,
  formatSummaryText
} = require('../../electron/lifelog-ai-summary')
const { getActiveProvider } = require('../../electron/ai-service')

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

/** 模拟模型返回：按顺序取，最后一个可重复使用 */
function mockChat(sequence) {
  const calls = []
  let i = 0
  return {
    calls,
    chat: async (args) => {
      calls.push(args)
      const item = sequence[Math.min(i, sequence.length - 1)]
      i += 1
      return typeof item === 'function' ? item(args) : item
    }
  }
}

// 模型只写定性文字，不写数字（与提示词要求一致）
const NARRATIVE = {
  headline: '主要在 demo 项目编码，其间穿插报表整理与资料浏览。',
  mainWork: [
    { text: '在代码编辑器中持续处理 demo 项目', evidence: 'observed' },
    { text: '用表格软件整理报表', evidence: 'observed' },
    { text: '浏览 GitHub 相关资料', evidence: 'inferred' }
  ],
  projects: [
    { project: 'demo', progress: '有持续编辑活动，但具体任务无法从聚合数据确认', evidence: 'inferred' }
  ],
  timeDistribution: '上午以编码为主，午后有一段没有采样记录，之后转向文档与浏览。',
  uncertainties: [
    '存在一段无采样记录的时间，无法判断当时在做什么',
    '项目内的具体任务无法从窗口聚合信息确认'
  ],
  suggestions: ['补采断档时段，或在下次总结前确认当天任务']
}

const OK = {
  ok: true,
  text: JSON.stringify(NARRATIVE),
  model: 'mock-model',
  providerId: 'mock-provider',
  usage: { total_tokens: 100 }
}

function tableCounts(db) {
  const tables = [
    'lifelog_sessions',
    'lifelog_window_events',
    'lifelog_context_events',
    'lifelog_file_activities'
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

/** 读取本机已有模型配置：只读，不打印 key */
function loadRealSettings() {
  const candidates = []
  if (process.env.LIFELOG_SETTINGS_FILE) candidates.push(process.env.LIFELOG_SETTINGS_FILE)
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'family-inventory', 'settings.json'))
    candidates.push(path.join(process.env.APPDATA, 'inventory-desktop', 'settings.json'))
  }
  for (const file of candidates) {
    try {
      return { file, settings: JSON.parse(fs.readFileSync(file, 'utf-8')) }
    } catch (e) {
      /* 换下一个候选 */
    }
  }
  return null
}

async function realModelExample(dayReport) {
  // 默认只用模拟模型；真实 API 必须显式开启，避免测试意外产生费用
  if (process.env.LIFELOG_SUMMARY_REAL !== '1') {
    console.log('SKIP  真实模型调用：默认模拟模型（设 LIFELOG_SUMMARY_REAL=1 启用真实 API）')
    return
  }
  const found = loadRealSettings()
  if (!found) {
    console.log('SKIP  真实模型调用：未找到 settings.json')
    return
  }
  const provider = getActiveProvider(found.settings)
  if (!provider || !provider.baseUrl || !provider.key || !provider.model) {
    console.log('SKIP  真实模型调用：没有可用的 AI 供应商配置')
    return
  }

  console.log(`\n真实模型调用：${provider.name || provider.id} / ${provider.model}（${provider.baseUrl}）`)
  const started = Date.now()
  const res = await generateActivitySummary({
    report: dayReport,
    settings: found.settings,
    // 真实调用只试一次重试，超时放宽到 60 秒
    options: { timeoutMs: 60000, retries: 1, retryDelayMs: 1500 }
  })
  const cost = Date.now() - started
  if (!res.ok) {
    console.log(`WARN  真实模型调用失败（${res.attempts} 次，${cost}ms）：${res.error}`)
    console.log('      这不影响上面的离线测试结论；可直接查看 prompt 与错误信息定位。')
    results.push({ name: '真实模型调用一次', ok: false, error: new Error(res.error), warn: true })
    return
  }

  const outDir = path.join(__dirname, 'logs')
  fs.mkdirSync(outDir, { recursive: true })
  const base = 'ai-summary-day-2026-12-17'
  const jsonPath = path.join(outDir, `${base}.json`)
  const txtPath = path.join(outDir, `${base}.txt`)
  const promptPath = path.join(outDir, `${base}.prompt.txt`)
  fs.writeFileSync(jsonPath, `${JSON.stringify(res.draft, null, 2)}\n`, 'utf8')
  fs.writeFileSync(txtPath, `${formatSummaryText(res.draft)}\n`, 'utf8')
  fs.writeFileSync(
    promptPath,
    `=== SYSTEM ===\n${res.prompt.system}\n\n=== USER ===\n${res.prompt.user}\n`,
    'utf8'
  )

  console.log(`PASS  真实模型调用一次：${res.draft.model.model} · ${res.attempts} 次 · ${res.elapsedMs}ms`)
  console.log(`      草稿 JSON：${jsonPath}`)
  console.log(`      可读总结：${txtPath}`)
  console.log(`      实际提示词：${promptPath}`)
  results.push({ name: '真实模型调用一次', ok: true, real: true })
}

async function main() {
  const { db, dbPath } = createTempDb()
  seedSimulatedDay(db)
  const agg = makeAggregator(db)
  const dayReport = agg.daily(T17(12, 0))
  const weekReport = agg.weekly(T17(12, 0))
  const monthReport = agg.monthly(T17(12, 0))
  const before = tableCounts(db)

  await test('提示词精简：只含聚合数据，不含路径/标题/URL', async () => {
    const prompt = buildSummaryPrompt(dayReport)
    assert.ok(prompt.system.includes('不要重新计算'))
    assert.ok(prompt.system.includes('observed'))
    assert.ok(prompt.user.includes(String(dayReport.totals.activeMs)), '应包含聚合活动时长')
    assert.ok(prompt.user.includes('demo'), '应包含项目名')
    assert.ok(prompt.user.includes('Code'), '应包含应用名')
    // 原始记录不得进入提示词
    assert.ok(!prompt.user.includes('D:\\code'), '不应包含文件路径')
    assert.ok(!prompt.user.includes('main.js'), '不应包含文件名')
    assert.ok(!prompt.user.includes('报表.xlsx'), '不应包含文档标题')
    assert.ok(!prompt.user.includes('https://'), '不应包含原始 URL')
    assert.ok(!prompt.user.includes('titles'), '不应包含窗口标题字段')
  })

  await test('日/周/月输入都能生成草稿，统计与聚合报告一致', async () => {
    for (const [report, kind] of [
      [dayReport, 'day'],
      [weekReport, 'week'],
      [monthReport, 'month']
    ]) {
      const mock = mockChat([OK])
      const res = await generateActivitySummary({
        report,
        options: { retryDelayMs: 0 },
        chat: mock.chat
      })
      assert.strictEqual(res.ok, true, `${kind} 生成失败：${res.error}`)
      assert.strictEqual(res.draft.kind, kind)
      assert.strictEqual(res.draft.label, report.label)
      assert.strictEqual(res.draft.status, 'draft')
      assert.strictEqual(res.draft.confirmed, false)
      assert.strictEqual(res.draft.stats.activeMs, report.totals.activeMs)
      assert.strictEqual(res.draft.stats.sessionMs, report.totals.sessionMs)
      assert.strictEqual(res.draft.stats.unobservedMs, report.totals.unobservedMs)
      assert.strictEqual(res.draft.model.model, 'mock-model')
      assert.strictEqual(res.draft.model.providerId, 'mock-provider')
      assert.strictEqual(res.attempts, 1)
      assert.ok(res.prompt.system.length > 100)
    }
  })

  await test('统计数值直接复制 09-B：应用/项目/文件/断档均未被模型改写', async () => {
    const mock = mockChat([OK])
    const res = await generateActivitySummary({ report: dayReport, options: { retryDelayMs: 0 }, chat: mock.chat })
    assert.strictEqual(res.ok, true)
    const stats = res.draft.stats
    assert.deepStrictEqual(
      stats.apps.map((a) => [a.app, a.activeMs]),
      dayReport.apps.map((a) => [a.app, a.activeMs])
    )
    assert.deepStrictEqual(
      stats.projects.map((p) => [p.project, p.activeMs]),
      dayReport.projects.map((p) => [p.project, p.activeMs])
    )
    assert.deepStrictEqual(stats.files.byVerdict, dayReport.files.byVerdict)
    assert.strictEqual(stats.sampleGaps.count, dayReport.totals.sampleGaps.count)
    assert.strictEqual(stats.sampleGaps.ms, dayReport.totals.sampleGaps.ms)
    assert.strictEqual(res.draft.checks.statsSource, 'lifelog-aggregator (09-B)')
    assert.strictEqual(res.draft.checks.savedToDatabase, false)
  })

  await test('模型在文字里乱报数字也不会改统计，文本仍用聚合值', async () => {
    const rogue = {
      ...OK,
      text: JSON.stringify({
        ...NARRATIVE,
        headline: '今天活动了 9 小时，效率很高'
      })
    }
    const mock = mockChat([rogue])
    const res = await generateActivitySummary({ report: dayReport, options: { retryDelayMs: 0 }, chat: mock.chat })
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.draft.stats.activeMs, dayReport.totals.activeMs)
    assert.notStrictEqual(res.draft.stats.activeMs, 9 * 60 * MIN)
    // 数字对不上：自动重试后仍不一致，草稿保留但标记待确认
    assert.strictEqual(res.draft.needsReview, true)
    assert.strictEqual(res.draft.checks.numberConsistent, false)
    assert.ok(res.warning.includes('待确认'))
    const text = formatSummaryText(res.draft)
    assert.ok(text.includes('2小时33分'), '可读文本必须使用聚合活动时长')
    assert.ok(text.includes('统计（直接引用 09-B 聚合，未由模型重算）'))
  })

  await test('正文数字与聚合一致：一次通过，不标记待确认', async () => {
    const consistent = {
      ...OK,
      text: JSON.stringify({
        ...NARRATIVE,
        timeDistribution: '有效活动 2小时33分，运行 3小时10分，空闲 5分。'
      })
    }
    const mock = mockChat([consistent])
    const res = await generateActivitySummary({
      report: dayReport,
      options: { retryDelayMs: 0 },
      chat: mock.chat
    })
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(res.attempts, 1)
    assert.strictEqual(res.draft.needsReview, false)
    assert.strictEqual(res.draft.checks.numberConsistent, true)
    assert.deepStrictEqual(res.draft.reviewReasons, [])
  })

  await test('正文数字不一致：先重新生成，第二次一致则通过', async () => {
    const bad = {
      ...OK,
      text: JSON.stringify({ ...NARRATIVE, timeDistribution: '有效活动 9 小时。' })
    }
    const mock = mockChat([bad, OK])
    const res = await generateActivitySummary({
      report: dayReport,
      options: { retries: 2, retryDelayMs: 0 },
      chat: mock.chat
    })
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(res.attempts, 2)
    assert.strictEqual(mock.calls.length, 2)
    assert.strictEqual(res.draft.needsReview, false)
  })

  await test('模型返回非 JSON：自动重试后成功', async () => {
    const mock = mockChat([
      { ok: true, text: '这不是 JSON', model: 'mock-model' },
      { ok: true, text: `\`\`\`json\n${JSON.stringify(NARRATIVE)}\n\`\`\``, model: 'mock-model' }
    ])
    const res = await generateActivitySummary({
      report: dayReport,
      options: { retries: 2, retryDelayMs: 0 },
      chat: mock.chat
    })
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(res.attempts, 2)
    assert.strictEqual(mock.calls.length, 2)
  })

  await test('超时：按配置重试后成功', async () => {
    const mock = mockChat([
      { ok: false, error: 'AI 请求超时（45000ms）', retryable: true, timeout: true },
      OK
    ])
    const res = await generateActivitySummary({
      report: dayReport,
      options: { retries: 2, retryDelayMs: 0 },
      chat: mock.chat
    })
    assert.strictEqual(res.ok, true, res.error)
    assert.strictEqual(res.attempts, 2)
    assert.strictEqual(res.draft.status, 'draft')
  })

  await test('401 等不可重试错误：只请求一次就返回失败', async () => {
    const mock = mockChat([
      { ok: false, status: 401, error: 'AI 接口返回 401: unauthorized', retryable: false },
      OK
    ])
    const res = await generateActivitySummary({
      report: dayReport,
      options: { retries: 2, retryDelayMs: 0 },
      chat: mock.chat
    })
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.attempts, 1)
    assert.strictEqual(mock.calls.length, 1)
    assert.ok(res.error.includes('401'))
    assert.strictEqual(res.draft, undefined)
  })

  await test('5xx 重试耗尽：返回失败且不产生草稿', async () => {
    const mock = mockChat([{ ok: false, status: 500, error: 'AI 接口返回 500', retryable: true }])
    const res = await generateActivitySummary({
      report: dayReport,
      options: { retries: 2, retryDelayMs: 0 },
      chat: mock.chat
    })
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.attempts, 3)
    assert.strictEqual(mock.calls.length, 3)
    assert.strictEqual(res.draft, undefined)
  })

  await test('空数据报告：不调用模型，直接返回原因', async () => {
    const empty = {
      ...dayReport,
      totals: { ...dayReport.totals, sessionMs: 0, activeMs: 0 }
    }
    const mock = mockChat([OK])
    const res = await generateActivitySummary({ report: empty, options: { retryDelayMs: 0 }, chat: mock.chat })
    assert.strictEqual(res.ok, false)
    assert.ok(res.error.includes('没有可总结'))
    assert.strictEqual(res.attempts, 0)
    assert.strictEqual(mock.calls.length, 0)
  })

  await test('可读总结：草稿标识、统计来源、不确定信息齐全', async () => {
    const mock = mockChat([OK])
    const res = await generateActivitySummary({ report: dayReport, options: { retryDelayMs: 0 }, chat: mock.chat })
    const text = formatSummaryText(res.draft)
    assert.ok(text.includes('草稿'))
    assert.ok(text.includes('未确认'))
    assert.ok(text.includes('2小时33分'))
    assert.ok(text.includes('09-B'))
    assert.ok(text.includes('【不确定信息】'))
    assert.ok(text.includes(NARRATIVE.uncertainties[0]))
    assert.ok(text.includes(NARRATIVE.mainWork[0].text))
    assert.ok(text.includes('[观测]'))
  })

  await test('只读：生成草稿前后各表行数一致，未写数据库', async () => {
    const mock = mockChat([OK])
    const res = await generateActivitySummary({ report: dayReport, options: { retryDelayMs: 0 }, chat: mock.chat })
    assert.strictEqual(res.ok, true)
    assert.deepStrictEqual(tableCounts(db), before)
  })

  // 真实模型调用（有配置才执行），并输出现成日报示例
  await realModelExample(dayReport)

  const failed = results.filter((r) => !r.ok && !r.warn)
  const warned = results.filter((r) => !r.ok && r.warn)
  console.log(`\n${results.length - failed.length - warned.length}/${results.length - warned.length} 通过`)
  if (warned.length) console.log(`真实调用未通过 ${warned.length} 项（不影响离线测试）：${warned[0].error.message}`)

  db.close()
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(dbPath + suffix, { force: true })
    } catch (e) {
      /* ignore */
    }
  }
  if (failed.length) {
    for (const f of failed) console.log(`  FAIL ${f.name}: ${f.error && f.error.stack ? f.error.stack : f.error}`)
    process.exitCode = 1
  }
}

main().catch((e) => {
  console.error('测试运行异常:', e)
  process.exit(1)
})
