'use strict'

// 任务07-B 集成测试：应用上下文识别接入 LifeLog 主链路。
//
// 运行（单测，不依赖 Electron / 原生 EXE）：
//   node lifelog\tests\app-context-integration.test.js
// 真实窗口短验证（会启动 win-event.exe，结束时清理）：
//   node lifelog\tests\app-context-integration.test.js --live 8
//
// 覆盖：窗口样本附加 context / 原始字段不变 / 窗口切换 / 未识别应用 / Office 空白窗口 /
//       浏览器记录附加 context / 过期探测丢弃 / 隐私窗口 / 暂停恢复 / 退出清理

const assert = require('assert')
const { EventEmitter } = require('events')
const { LifeLog } = require('../index')
const { BrowserUrlCollector } = require('../browser/url-collector')
const { STATES } = require('../activity-sample')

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const CONTEXT_KEYS = ['app', 'category', 'documentName', 'projectName', 'filePath', 'projectPath', 'confidence']

// ---------- 假采集底座（不新增采集器，只替换底层数据源） ----------

class FakeProvider {
  constructor(window) {
    this.ready = false
    this.window = window
    this.calls = 0
  }
  async init() {
    this.ready = true
  }
  setWindow(window) {
    this.window = window
  }
  sample() {
    this.calls += 1
    return { ok: true, ts: Date.now(), window: { ...this.window } }
  }
  health() {
    return { ready: this.ready }
  }
}

class FakeWatcher extends EventEmitter {
  constructor() {
    super()
    this.started = false
  }
  async start() {
    this.started = true
    this.emit('ready')
  }
  async stop() {
    this.started = false
  }
  health() {
    return { started: this.started }
  }
}

/** 与已冻结 IdleProvider 行为一致的假实现：pause 会同步发一次 paused 采样 */
class FakeIdle extends EventEmitter {
  constructor() {
    super()
    this._state = STATES.ACTIVE
  }
  async start() {
    this.push(STATES.ACTIVE, 'power-monitor:startup')
  }
  async stop() {}
  pause() {
    if (this._state !== STATES.PAUSED) this.push(STATES.PAUSED, 'lifecycle:paused')
    return this.health()
  }
  unpause() {
    if (this._state === STATES.PAUSED) this.push(STATES.ACTIVE, 'power-monitor:poll')
    return this.health()
  }
  push(state, source) {
    const ts = Date.now()
    const sample = {
      timestamp: ts,
      state,
      idleSeconds: state === STATES.IDLE ? 200 : 1,
      source,
      stateSince: ts,
      awaySince: state === STATES.IDLE ? ts - 200000 : null
    }
    this._state = state
    this.emit('sample', sample, { previousState: null, changed: true, source })
    return sample
  }
  health() {
    return { state: this._state }
  }
}

function makeLifeLog(window, extra = {}) {
  const provider = new FakeProvider(window)
  const watcher = new FakeWatcher()
  const idle = new FakeIdle()
  const lifelog = new LifeLog({ provider, watcher, idle, logger: quiet, pollIntervalMs: 50, ...extra })
  const samples = []
  lifelog.on('sample', (sample, meta) => samples.push({ sample, meta }))
  return { lifelog, provider, watcher, idle, samples }
}

function waitFor(fn, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const tick = () => {
      const v = fn()
      if (v) return resolve(v)
      if (Date.now() - t0 > timeoutMs) return resolve(null)
      setTimeout(tick, 25)
    }
    tick()
  })
}

// 真实窗口形状的样本（取自任务07-A 采集的真实标题）
const WINDOW = {
  vscode: {
    app: 'Code',
    pid: 900,
    windowId: 1001,
    title: 'package.json - inventory-desktop - Visual Studio Code',
    exePath: 'C:\\Users\\4070\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe'
  },
  explorer: {
    app: 'explorer',
    pid: 910,
    windowId: 2002,
    title: 'C:\\Users\\4070\\Documents - 文件资源管理器',
    exePath: 'C:\\Windows\\explorer.exe'
  },
  word: {
    app: 'WINWORD.EXE',
    pid: 920,
    windowId: 3003,
    title: 'Word',
    exePath: 'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE'
  },
  unknown: {
    app: 'WorkBuddy',
    pid: 930,
    windowId: 4004,
    title: 'WorkBuddy',
    exePath: 'C:\\Program Files\\WorkBuddy\\WorkBuddy.exe'
  },
  traeSolo: {
    app: 'TRAE SOLO CN',
    pid: 940,
    windowId: 4505,
    title: 'TraeWork CN',
    exePath: 'C:\\Users\\4070\\AppData\\Local\\Programs\\Trae CN\\Trae CN.exe'
  },
  edge: {
    app: 'Microsoft Edge',
    pid: 950,
    windowId: 5005,
    title: 'Example Domain - 个人 - Microsoft Edge',
    exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  },
  edgePrivate: {
    app: 'Microsoft Edge',
    pid: 951,
    windowId: 5006,
    title: '无标题 - [InPrivate] - Microsoft Edge',
    exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  }
}

/** 假 URL 探测客户端：按预置结果返回，可配置延迟以模拟“探测期间窗口切换” */
class FakeProbeClient {
  constructor(value, delayMs = 0) {
    this.value = value
    this.delayMs = delayMs
    this.calls = 0
    this.hwnds = []
  }
  async start() {
    return { proto: 1 }
  }
  async stop() {}
  async probe(hwnd) {
    this.calls += 1
    this.hwnds.push(hwnd)
    if (this.delayMs) await sleep(this.delayMs)
    return { ok: true, value: this.value, via: 'name', tries: 1, ms: this.delayMs }
  }
  health() {
    return { running: true, probes: this.calls }
  }
}

async function main() {
  // ---------- 1. 窗口样本附加 context ----------
  await test('窗口样本附加 context，原始采集字段原样保留', async () => {
    const { lifelog, samples } = makeLifeLog(WINDOW.vscode)
    await lifelog.start()
    await waitFor(() => samples.length > 0)
    const s = samples[0].sample

    // 原始字段：与采集底座产出的完全一致
    assert.strictEqual(s.app, 'Code')
    assert.strictEqual(s.pid, 900)
    assert.strictEqual(s.windowId, 1001)
    assert.strictEqual(s.title, 'package.json - inventory-desktop - Visual Studio Code')
    assert.strictEqual(s.url, null)
    assert.strictEqual(s.filePath, null)
    assert.strictEqual(s.projectPath, null)
    assert.strictEqual(s.state, STATES.ACTIVE)
    assert.strictEqual(typeof s.timestamp, 'number')
    assert.strictEqual(typeof s.quality, 'string')
    assert.ok(
      s.source === 'poll' || s.source === 'win-event:foreground' || s.source === 'win-event:title',
      'source 仍由采集通道决定'
    )

    // context 是独立追加的字段，7 个固定键且顺序固定
    assert.deepStrictEqual(Object.keys(s.context), CONTEXT_KEYS)
    assert.deepStrictEqual(s.context, {
      app: 'vscode',
      category: 'coding',
      documentName: 'package.json',
      projectName: 'inventory-desktop',
      filePath: null,
      projectPath: null,
      confidence: 'high'
    })
    await lifelog.stop()
  })

  // ---------- 2. 窗口切换 ----------
  await test('窗口切换：context 跟随当前窗口，不残留上一个文档', async () => {
    const { lifelog, provider, samples } = makeLifeLog(WINDOW.vscode)
    await lifelog.start()
    await waitFor(() => samples.length > 0)

    provider.setWindow(WINDOW.explorer)
    const switched = await waitFor(() =>
      samples.find((x) => x.sample.windowId === WINDOW.explorer.windowId)
    )
    assert.ok(switched, '应采到切换后的窗口样本')
    assert.deepStrictEqual(switched.sample.context, {
      app: 'explorer',
      category: 'file-manager',
      documentName: 'Documents',
      projectName: 'Documents',
      filePath: null,
      projectPath: 'C:\\Users\\4070\\Documents',
      confidence: 'high'
    })
    await lifelog.stop()
  })

  // ---------- 3. 未识别应用 ----------
  await test('未识别应用：保留原始应用名，分类与路径全部 null', async () => {
    const { lifelog, samples } = makeLifeLog(WINDOW.unknown)
    await lifelog.start()
    await waitFor(() => samples.length > 0)
    assert.deepStrictEqual(samples[0].sample.context, {
      app: 'WorkBuddy',
      category: null,
      documentName: null,
      projectName: null,
      filePath: null,
      projectPath: null,
      confidence: 'unknown'
    })
    await lifelog.stop()
  })

  // ---------- 4. Office 空白窗口 ----------
  await test('Office 空白窗口：应用识别成功，文档名 null（不猜）', async () => {
    const { lifelog, samples } = makeLifeLog(WINDOW.word)
    await lifelog.start()
    await waitFor(() => samples.length > 0)
    assert.deepStrictEqual(samples[0].sample.context, {
      app: 'word',
      category: 'office',
      documentName: null,
      projectName: null,
      filePath: null,
      projectPath: null,
      confidence: 'medium'
    })
    await lifelog.stop()
  })

  // ---------- 5. 只有工作区名，不编造路径 ----------
  await test('TRAE SOLO：只有工作区名时给 projectName，路径保持 null', async () => {
    const { lifelog, samples } = makeLifeLog(WINDOW.traeSolo)
    await lifelog.start()
    await waitFor(() => samples.length > 0)
    const ctx = samples[0].sample.context
    assert.strictEqual(ctx.app, 'trae')
    assert.strictEqual(ctx.category, 'coding')
    assert.strictEqual(ctx.projectName, 'TraeWork CN')
    assert.strictEqual(ctx.projectPath, null, '标题里没有路径就不许拼一个')
    assert.strictEqual(ctx.filePath, null)
    await lifelog.stop()
  })

  // ---------- 6. 浏览器记录附加 context ----------
  await test('浏览器记录：URL + 页面标题 → context，原始记录字段不变', async () => {
    const { lifelog } = makeLifeLog(WINDOW.edge)
    const client = new FakeProbeClient('https://example.com/docs/spec?utm_source=x')
    const collector = new BrowserUrlCollector({ client, logger: quiet })
    const records = []
    collector.on('record', (r) => records.push(r))
    collector.attach(lifelog)
    await collector.start()

    await lifelog.start()
    await waitFor(() => records.length > 0)
    const rec = records[0]

    // 原始记录字段
    assert.strictEqual(rec.hwnd, WINDOW.edge.windowId)
    assert.strictEqual(rec.pid, WINDOW.edge.pid)
    assert.strictEqual(rec.browser, 'edge')
    assert.strictEqual(rec.url, 'https://example.com/docs/spec')
    assert.strictEqual(rec.domain, 'example.com')
    assert.strictEqual(rec.windowTitle, WINDOW.edge.title)
    assert.strictEqual(rec.title, 'Example Domain')
    assert.strictEqual(rec.source, 'uia')

    assert.deepStrictEqual(Object.keys(rec.context), CONTEXT_KEYS)
    assert.deepStrictEqual(rec.context, {
      app: 'edge',
      category: 'browsing',
      documentName: 'Example Domain',
      projectName: null,
      filePath: null,
      projectPath: null,
      confidence: 'high'
    })

    await collector.stop()
    await lifelog.stop()
  })

  // ---------- 7. 探测期间窗口切换：过期结果丢弃 ----------
  await test('窗口关联：探测期间切走窗口，旧窗口的 URL 不得记到新窗口', async () => {
    const { lifelog, provider } = makeLifeLog(WINDOW.edge)
    const client = new FakeProbeClient('https://example.com/old-page', 200)
    const collector = new BrowserUrlCollector({ client, logger: quiet })
    const records = []
    collector.on('record', (r) => records.push(r))
    collector.attach(lifelog)
    await collector.start()

    await lifelog.start()
    await sleep(50) // 让 Edge 样本先触发一次慢探测
    provider.setWindow(WINDOW.vscode) // 探测还没返回就切走

    await sleep(400)
    assert.strictEqual(
      records.filter((r) => r.hwnd === WINDOW.edge.windowId).length,
      0,
      '旧窗口的记录必须丢弃'
    )
    assert.ok(
      collector.health().staleWindowDropped >= 1,
      '过期窗口探测应计数，便于排障'
    )

    await collector.stop()
    await lifelog.stop()
  })

  // ---------- 8. 隐私窗口 ----------
  await test('隐私窗口：url=null，context 不猜文档名、不出现路径', async () => {
    const { lifelog } = makeLifeLog(WINDOW.edgePrivate)
    const client = new FakeProbeClient('https://example.com/secret')
    const collector = new BrowserUrlCollector({ client, logger: quiet })
    const records = []
    collector.on('record', (r) => records.push(r))
    collector.attach(lifelog)
    await collector.start()

    await lifelog.start()
    await waitFor(() => records.length > 0)
    const rec = records[0]

    assert.strictEqual(client.calls, 0, '隐私窗口不得探测地址栏')
    assert.strictEqual(rec.url, null)
    assert.strictEqual(rec.private, true)
    assert.strictEqual(rec.context.app, 'edge')
    assert.strictEqual(rec.context.category, 'browsing')
    assert.strictEqual(rec.context.documentName, null)
    assert.strictEqual(rec.context.filePath, null)
    assert.strictEqual(rec.context.projectPath, null)

    await collector.stop()
    await lifelog.stop()
  })

  // ---------- 9. 暂停恢复 ----------
  await test('暂停恢复：锁屏期间不产样本（也就没有 context），解锁后立即恢复', async () => {
    const { lifelog, idle, samples } = makeLifeLog(WINDOW.vscode)
    await lifelog.start()
    await waitFor(() => samples.length > 0)

    idle.push(STATES.LOCKED, 'power-monitor:lock')
    assert.strictEqual(lifelog.gate().suspended, true)
    await sleep(30)
    const frozen = samples.length
    await sleep(250)
    assert.strictEqual(samples.length, frozen, '锁屏期间不得产生样本')

    idle.push(STATES.ACTIVE, 'power-monitor:unlock')
    const resumed = await waitFor(() => samples.length > frozen)
    assert.ok(resumed, '解锁后应立即补采一次')
    const ctx = samples[samples.length - 1].sample.context
    assert.strictEqual(ctx.app, 'vscode', '恢复后的首帧必须带 context')
    await lifelog.stop()
  })

  // ---------- 10. 退出清理 ----------
  await test('退出清理：stop 后不再采样、订阅解除、win-event 停止', async () => {
    const { lifelog, watcher, idle, samples } = makeLifeLog(WINDOW.vscode)
    const client = new FakeProbeClient('https://example.com/')
    const collector = new BrowserUrlCollector({ client, logger: quiet })
    const records = []
    collector.on('record', (r) => records.push(r))
    collector.attach(lifelog)
    await collector.start()
    await lifelog.start()
    await waitFor(() => samples.length > 0)

    await collector.stop()
    assert.strictEqual(collector.health().started, false)
    assert.strictEqual(collector._unsub, null, '窗口样本订阅必须解除')

    await lifelog.stop()
    assert.strictEqual(watcher.started, false, 'win-event 通道应停止')
    assert.strictEqual(idle.listenerCount('sample'), 0, '状态订阅必须清理')
    assert.strictEqual(lifelog.listenerCount('sample'), 0, '外部订阅随 stop 清理')

    const frozenSamples = samples.length
    const frozenRecords = records.length
    await sleep(150)
    assert.strictEqual(samples.length, frozenSamples, '退出后不得再有窗口样本')
    assert.strictEqual(records.length, frozenRecords, '退出后不得再有浏览记录')
  })

  const passed = results.filter((r) => r.ok).length
  console.log(`\n应用上下文集成测试：${passed}/${results.length} 通过`)
  if (passed !== results.length) {
    process.exitCode = 1
    // 断言失败会跳过用例内的 stop()，可能有定时器没清，兜底结束进程避免挂住
    setTimeout(() => process.exit(1), 200).unref()
  }
}

/** --live：真实窗口短验证（启动 win-event.exe，结束时清理，不写库/不出 UI） */
async function live() {
  const seconds = Number(process.argv[3] || 8)
  const lifelog = new LifeLog({ logger: quiet })
  let changes = 0
  lifelog.on('change', (sample) => {
    changes += 1
    const c = sample.context || {}
    console.log(
      `${new Date(sample.timestamp).toISOString()} app=${sample.app || '?'} | title=${sample.title || '(无标题)'} | ` +
        `ctx=${c.app || '-'}/${c.category || '-'}/${c.confidence || '-'} ` +
        `doc=${c.documentName || '-'} project=${c.projectName || '-'} ` +
        `path=${c.filePath || c.projectPath || '-'}`
    )
  })
  if (process.env.LIFELOG_SAMPLE_LOG === '1') {
    lifelog.on('sample', (s) => console.log(`  sample ctx=${JSON.stringify(s.context)}`))
  }
  await lifelog.start()
  console.log(`[live] 真实窗口识别中，${seconds} 秒内请切换几个窗口…`)
  await sleep(seconds * 1000)
  await lifelog.stop()
  console.log(`[live] 结束：变化 ${changes} 次，采集已停止，win-event 已退出`)
}

const entry = process.argv.includes('--live')
  ? live().then(() => process.exit(0))
  : main()

entry.catch((e) => {
  console.error('测试运行异常:', e)
  process.exitCode = 1
})
