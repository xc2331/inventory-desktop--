'use strict'

// LifeLog 采集门控集成测试：不依赖 Electron / 原生 EXE，用假 provider、假 watcher、假 IdleProvider 驱动。
// 运行：node lifelog/tests/lifelog-gate.test.js
//
// 覆盖：active/idle/unknown 正常采集并带状态标记 / locked/sleep/paused 暂停 /
//       恢复立即采样 / 手动 pause-resume / 状态事件只在变化时落库 / 停启清理

const assert = require('assert')
const { EventEmitter } = require('events')
const { LifeLog } = require('../index')
const { WindowActivityCollector } = require('../collectors/window-collector')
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

class FakeProvider {
  constructor() {
    this.ready = false
    this.calls = 0
  }

  async init() {
    this.ready = true
  }

  sample() {
    this.calls += 1
    return {
      ok: true,
      ts: Date.now(),
      window: {
        app: 'code.exe',
        pid: 4242,
        windowId: 100 + this.calls,
        title: `t-${this.calls}`,
        exePath: 'C:\\fake\\code.exe'
      }
    }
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

/** 假 IdleProvider：行为与已冻结实现一致（pause 会同步发一次 paused 采样） */
class FakeIdle extends EventEmitter {
  constructor() {
    super()
    this._state = STATES.ACTIVE
    this.starts = 0
    this.stops = 0
  }

  async start() {
    this.starts += 1
    this.push(STATES.ACTIVE, 'power-monitor:startup')
  }

  async stop() {
    this.stops += 1
  }

  pause() {
    if (this._state === STATES.PAUSED) return this.health()
    this.push(STATES.PAUSED, 'lifecycle:paused')
    return this.health()
  }

  unpause() {
    if (this._state !== STATES.PAUSED) return this.health()
    this.push(STATES.ACTIVE, 'power-monitor:poll')
    return this.health()
  }

  /** 驱动一次状态采样；返回本次样本 */
  push(state, source, extra = {}) {
    const ts = Date.now()
    const sample = {
      timestamp: ts,
      state,
      idleSeconds: extra.idleSeconds === undefined ? (state === STATES.IDLE ? 200 : 1) : extra.idleSeconds,
      source: source || 'power-monitor:poll',
      stateSince: extra.stateSince === undefined ? ts - (state === STATES.IDLE ? 200000 : 500) : extra.stateSince,
      awaySince: extra.awaySince === undefined ? null : extra.awaySince
    }
    this._state = state
    this.emit('sample', sample, {
      previousState: null,
      changed: true,
      stateSince: sample.stateSince,
      awaySince: sample.awaySince,
      detectedAt: ts,
      idleSeconds: sample.idleSeconds,
      source: sample.source,
      degraded: false,
      backdatedMs: 0
    })
    return sample
  }

  health() {
    return { state: this._state }
  }
}

/** 记录落库调用的假存储，用于断言"只在变化时写一行" */
function makeFakeStore() {
  return {
    saved: [],
    flushes: 0,
    save(event) {
      this.saved.push(event)
      return { inserted: true, id: this.saved.length }
    },
    flush() {
      this.flushes += 1
      return { inserted: false, pending: 0 }
    }
  }
}

function makeLifeLog() {
  const provider = new FakeProvider()
  const watcher = new FakeWatcher()
  const idle = new FakeIdle()
  const store = makeFakeStore()
  const lifelog = new LifeLog({
    provider,
    watcher,
    idle,
    logger: quiet,
    pollIntervalMs: 60,
    stateStore: store
  })
  const samples = []
  const states = []
  const gates = []
  lifelog.on('sample', (s) => samples.push(s))
  lifelog.on('state', (s, meta) => states.push({ state: s.state, meta }))
  lifelog.on('gate', (g) => gates.push(g))
  return { lifelog, provider, watcher, idle, store, samples, states, gates }
}

async function main() {
  await test('启动：窗口采集就绪，初始状态强制落库且只写一行', async () => {
    const { lifelog, idle, store, samples } = makeLifeLog()
    await lifelog.start()
    assert.equal(idle.starts, 1)
    assert.equal(store.saved.length, 1, '启动后必须保存初始状态')
    assert.equal(store.saved[0].state, STATES.ACTIVE)
    assert.equal(store.saved[0].initial, true)
    assert.ok(samples.length >= 1, '启动应立即采样')
    assert.equal(lifelog.gate().suspended, false)
    await lifelog.stop()
  })

  await test('active → idle → active：采集不中断，样本带 idle/active 标记', async () => {
    const { lifelog, idle, store, samples, gates } = makeLifeLog()
    await lifelog.start()
    const base = samples.length

    idle.push(STATES.IDLE, 'power-monitor:poll', { awaySince: Date.now() - 200000 })
    assert.equal(lifelog.state().state, STATES.IDLE)
    await sleep(150)
    const idleSamples = samples.slice(base).filter((s) => s.state === STATES.IDLE)
    assert.ok(idleSamples.length >= 1, 'idle 时窗口采集应继续，只是标记 idle')
    assert.equal(lifelog.gate().suspended, false, 'idle 不暂停采集')

    const before = samples.length
    idle.push(STATES.ACTIVE, 'power-monitor:poll')
    assert.equal(lifelog.state().state, STATES.ACTIVE)
    await sleep(150)
    assert.ok(samples.length > before, '恢复 active 后继续采样')
    assert.equal(gates.filter((g) => g.suspended).length, 0, '全程未暂停')
    // active / idle / active 三次变化 + 初始，共 4 行
    assert.equal(store.saved.length, 3)
    await lifelog.stop()
  })

  await test('locked：暂停窗口采集，恢复后立即补采一次', async () => {
    const { lifelog, idle, samples } = makeLifeLog()
    await lifelog.start()
    idle.push(STATES.LOCKED, 'power-monitor:lock')
    assert.equal(lifelog.gate().suspended, true)
    assert.equal(lifelog.gate().reason, 'state:locked')
    await sleep(50)
    const frozen = samples.length
    await sleep(250)
    assert.equal(samples.length, frozen, '锁屏期间不得产生窗口样本')

    const before = samples.length
    idle.push(STATES.ACTIVE, 'power-monitor:unlock')
    assert.equal(lifelog.gate().suspended, false)
    assert.ok(samples.length > before, '解锁后应立即补采，不等下个周期')
    await lifelog.stop()
  })

  await test('sleep：暂停采集，唤醒后恢复', async () => {
    const { lifelog, idle, samples } = makeLifeLog()
    await lifelog.start()
    idle.push(STATES.SLEEP, 'power-monitor:suspend')
    assert.equal(lifelog.gate().suspended, true)
    assert.equal(lifelog.gate().reason, 'state:sleep')
    await sleep(50)
    const frozen = samples.length
    await sleep(200)
    assert.equal(samples.length, frozen)
    idle.push(STATES.ACTIVE, 'power-monitor:resume')
    assert.equal(lifelog.gate().suspended, false)
    await sleep(120)
    assert.ok(samples.length > frozen, '唤醒后恢复采集')
    await lifelog.stop()
  })

  await test('unknown：采集继续但标记 unknown，且不计入 active', async () => {
    const { lifelog, idle, samples, store } = makeLifeLog()
    await lifelog.start()
    idle.push(STATES.UNKNOWN, 'power-monitor:error', { idleSeconds: null })
    assert.equal(lifelog.state().state, STATES.UNKNOWN)
    assert.equal(lifelog.gate().suspended, false, 'unknown 不等于无效数据，继续采集')
    const before = samples.length
    await sleep(150)
    const unknownSamples = samples.slice(before).filter((s) => s.state === STATES.UNKNOWN)
    assert.ok(unknownSamples.length >= 1, 'unknown 期间样本应标记 unknown')
    assert.equal(store.saved[store.saved.length - 1].state, STATES.UNKNOWN, 'unknown 独立成行')
    await lifelog.stop()
  })

  await test('手动 pause / resume：暂停采集，恢复必须重新检测而非直接 active', async () => {
    const { lifelog, idle, samples } = makeLifeLog()
    await lifelog.start()
    lifelog.pause('test-manual')
    assert.equal(lifelog.state().state, STATES.PAUSED)
    assert.equal(lifelog.gate().suspended, true)
    await sleep(50)
    const frozen = samples.length
    await sleep(200)
    assert.equal(samples.length, frozen, '暂停期间不得产生样本')

    lifelog.resume()
    assert.equal(lifelog.state().state, STATES.ACTIVE)
    assert.equal(lifelog.gate().suspended, false)
    assert.ok(samples.length > frozen, '恢复后立即采样')
    assert.equal(idle.starts, 1, '暂停恢复不得重启 IdleProvider')
    await lifelog.stop()
  })

  await test('重复 start 不产生重复实例、不重复写初始状态', async () => {
    const { lifelog, idle, store } = makeLifeLog()
    await lifelog.start()
    await lifelog.start()
    await lifelog.start()
    assert.equal(idle.starts, 1)
    assert.equal(store.saved.length, 1)
    await lifelog.stop()
    await lifelog.stop()
    assert.equal(idle.stops, 1)
  })

  await test('stop 清理：状态订阅移除，采集器停表，再次 start 可重新运行', async () => {
    const { lifelog, idle, samples, watcher } = makeLifeLog()
    await lifelog.start()
    await lifelog.stop()
    assert.equal(idle.listenerCount('sample'), 0, 'IdleProvider 订阅必须清理')
    assert.equal(watcher.started, false, 'win-event 客户端应停止')
    const frozen = samples.length
    idle.push(STATES.LOCKED, 'power-monitor:lock')
    await sleep(120)
    assert.equal(samples.length, frozen, '停止后不得再有样本')
  })

  await test('状态处理异常不冒泡：存储抛错只记录，不影响窗口采集与主流程', async () => {
    const provider = new FakeProvider()
    const watcher = new FakeWatcher()
    const idle = new FakeIdle()
    const store = {
      save() {
        throw new Error('boom')
      },
      flush() {
        throw new Error('boom')
      }
    }
    const lifelog = new LifeLog({ provider, watcher, idle, logger: quiet, pollIntervalMs: 60, stateStore: store })
    const samples = []
    lifelog.on('sample', (s) => samples.push(s))
    await lifelog.start()
    idle.push(STATES.IDLE, 'power-monitor:poll')
    idle.push(STATES.UNKNOWN, 'power-monitor:error')
    idle.push(STATES.ACTIVE, 'power-monitor:poll')
    assert.equal(lifelog.state().state, STATES.ACTIVE)
    assert.ok(samples.length >= 2, '存储异常不得中断窗口采集')
    await lifelog.stop()
  })

  await test('窗口采集器：暂停时忽略原生事件，恢复后重建定时器', async () => {
    const watcher = new FakeWatcher()
    const provider = new FakeProvider()
    const collector = new WindowActivityCollector({
      provider,
      watcher,
      logger: quiet,
      pollIntervalMs: 60
    })
    const samples = []
    collector.on('sample', (s) => samples.push(s))
    await collector.start()
    await sleep(100)
    collector.suspend('test')
    await sleep(30)
    const frozen = samples.length
    watcher.emit('event', { kind: 'foreground', hwnd: 999, ts: Date.now() })
    await sleep(200)
    assert.equal(samples.length, frozen, '挂起期间事件与轮询都不得采样')
    assert.equal(collector.health().suspended, true)
    collector.resume('test')
    assert.ok(samples.length > frozen, '恢复后立即采样')
    assert.equal(collector.health().suspended, false)
    // 原生事件进程未被重启
    assert.equal(watcher.started, true)
    await collector.stop()
  })

  const passed = results.filter((r) => r.ok).length
  console.log(`\nLifeLog 门控集成测试：${passed}/${results.length} 通过`)
  if (passed !== results.length) process.exitCode = 1
}

main().catch((e) => {
  console.error('测试运行异常:', e)
  process.exitCode = 1
})
