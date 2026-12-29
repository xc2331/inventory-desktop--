'use strict'

// IdleProvider 独立测试：不依赖 Electron 运行时，用假 powerMonitor 驱动。
// 运行：node lifelog/tests/idle-provider.test.js
//
// 覆盖：状态切换 / 阈值边界 / 空闲起点回溯 / 锁屏与唤醒优先级 /
//       检测异常与恢复 / paused 优先级 / 监听器清理 / 周期采样

const assert = require('assert')
const { EventEmitter } = require('events')
const {
  IdleProvider,
  createIdleProvider,
  DEFAULT_ACTIVE_THRESHOLD_SECONDS,
  DEFAULT_POLL_INTERVAL_MS,
  IDLE_SOURCES,
  POWER_EVENTS
} = require('../collectors/idle-provider')
const { STATES } = require('../activity-sample')

// ---------- 测试脚手架 ----------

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class FakePowerMonitor extends EventEmitter {
  constructor(opts = {}) {
    super()
    this.idleTime = opts.idleTime ?? 0
    this.idleState = opts.idleState ?? null
    this.failIdleTime = false
    this.failIdleState = false
    this.thresholdSeen = null
    this.calls = 0
  }

  getSystemIdleTime() {
    this.calls += 1
    if (this.failIdleTime) throw new Error('GetLastInputInfo failed')
    return typeof this.idleTime === 'function' ? this.idleTime() : this.idleTime
  }

  getSystemIdleState(threshold) {
    this.thresholdSeen = threshold
    if (this.failIdleState) throw new Error('getSystemIdleState failed')
    if (this.idleState) return this.idleState
    const t = typeof this.idleTime === 'function' ? this.idleTime() : this.idleTime
    return t >= threshold ? 'idle' : 'active'
  }
}

function make(opts = {}) {
  const monitor = opts.monitor === undefined ? new FakePowerMonitor(opts) : opts.monitor
  const changes = []
  const provider = new IdleProvider({
    powerMonitor: monitor,
    activeThresholdSeconds: opts.threshold,
    pollIntervalMs: opts.pollIntervalMs,
    logger: { info() {}, warn() {}, error() {} }
  })
  provider.on('change', (s, m) => changes.push({ sample: s, meta: m }))
  return { provider, monitor, changes }
}

/** 受控时钟：让时间戳断言精确且无需真实等待 */
function installClock(startMs = 1700000000000) {
  const realNow = Date.now
  let now = startMs
  Date.now = () => now
  return {
    now: () => now,
    advance: (ms) => {
      now += ms
      return now
    },
    restore: () => {
      Date.now = realNow
    }
  }
}

/** 可让指定事件注册抛错的假 powerMonitor，用于验证部分注册失败的回滚 */
class FlakyPowerMonitor extends FakePowerMonitor {
  constructor(opts = {}) {
    super(opts)
    this.failOnEvent = opts.failOnEvent || null
    this.removed = []
  }

  on(ev, fn) {
    if (this.failOnEvent === ev) throw new Error('on() failed for ' + ev)
    super.on(ev, fn)
    return this
  }

  removeListener(ev, fn) {
    this.removed.push(ev)
    return super.removeListener(ev, fn)
  }
}

// ---------- 用例 ----------

async function main() {
  await test('启动后首次采样输出完整字段，从 unknown 变为 active', async () => {
    const { provider, monitor, changes } = make({ idleTime: 3 })
    await provider.start()
    try {
      assert.strictEqual(changes.length, 1)
      assert.strictEqual(changes[0].meta.previousState, STATES.UNKNOWN)
      const s = changes[0].sample
      assert.strictEqual(s.state, STATES.ACTIVE)
      assert.strictEqual(typeof s.timestamp, 'number')
      assert.strictEqual(s.idleSeconds, 3)
      assert.strictEqual(s.source, IDLE_SOURCES.STARTUP)
      assert.ok(Number.isFinite(s.stateSince))
      assert.ok(Object.prototype.hasOwnProperty.call(s, 'stateSince'))
      // 只用了秒数接口与状态枚举，不触碰任何输入内容
      assert.ok(monitor.calls >= 1)
      assert.strictEqual(monitor.thresholdSeen, DEFAULT_ACTIVE_THRESHOLD_SECONDS)
    } finally {
      await provider.stop()
    }
  })

  await test('默认阈值 180 秒且可配置', async () => {
    const a = make({ threshold: undefined })
    assert.strictEqual(a.provider.thresholdSeconds, 180)
    assert.strictEqual(a.provider.health().thresholdSource, 'default')
    const b = make({ threshold: 30 })
    assert.strictEqual(b.provider.thresholdSeconds, 30)
    assert.strictEqual(b.provider.health().thresholdSource, 'option')
    const c = createIdleProvider({ powerMonitor: new FakePowerMonitor(), activeThresholdSeconds: 45 })
    assert.strictEqual(c.thresholdSeconds, 45)
  })

  await test('非法阈值与非法间隔回退默认值', () => {
    for (const bad of [0, -5, NaN, Infinity, 'abc', null]) {
      const { provider } = make({ threshold: bad })
      assert.strictEqual(provider.thresholdSeconds, 180, `阈值 ${String(bad)} 应回退 180`)
      if (bad !== undefined) {
        // 明确传入非法值时也按默认处理
        assert.strictEqual(provider.health().thresholdSource, 'default')
      }
    }
    const { provider } = make({ pollIntervalMs: 0 })
    assert.strictEqual(provider.pollIntervalMs, DEFAULT_POLL_INTERVAL_MS)
  })

  await test('阈值边界：179 秒 active，180 秒 idle，181 秒 idle', async () => {
    const { provider, monitor } = make({ idleTime: 179 })
    const s1 = provider.sample()
    assert.strictEqual(s1.state, STATES.ACTIVE, '179 < 180 应为 active')
    monitor.idleTime = 180
    const s2 = provider.sample()
    assert.strictEqual(s2.state, STATES.IDLE, '180 == 180 应为 idle')
    monitor.idleTime = 181
    const s3 = provider.sample()
    assert.strictEqual(s3.state, STATES.IDLE)
  })

  await test('自定义阈值 30 秒的边界', () => {
    const { provider, monitor } = make({ idleTime: 29, threshold: 30 })
    assert.strictEqual(provider.sample().state, STATES.ACTIVE)
    monitor.idleTime = 30
    assert.strictEqual(provider.sample().state, STATES.IDLE)
    assert.strictEqual(monitor.thresholdSeen, 30)
  })

  await test('进入 idle 时时间戳回溯到最后一次输入时间', () => {
    // 用受控时钟模拟“输入后安静 240 秒”，避免真实等待
    const realNow = Date.now
    let clock = 1700000000000
    Date.now = () => clock
    try {
      const { provider, monitor, changes } = make({ idleTime: 0 })
      const s0 = provider.sample()
      assert.strictEqual(s0.state, STATES.ACTIVE)
      clock += 240000 // 此后没有任何输入
      monitor.idleTime = 240
      const s1 = provider.sample()
      assert.strictEqual(s1.state, STATES.IDLE)
      const backdated = s1.timestamp - s1.stateSince
      assert.strictEqual(backdated, 240000, `回溯应精确为 240000ms，实际 ${backdated}`)
      assert.strictEqual(s1.stateSince, s0.stateSince, '空闲起点应等于最后一次输入时刻')
      const last = changes[changes.length - 1]
      assert.strictEqual(last.meta.previousState, STATES.ACTIVE)
      assert.strictEqual(last.meta.backdatedMs, 240000)
      assert.strictEqual(provider.health().stateSince, s1.stateSince)
      assert.strictEqual(s1.awaySince, s0.stateSince, '离开起点 = 空闲起点')
      // 同一段空闲内继续采样，状态起点与离开起点都保持不变
      clock += 2000
      monitor.idleTime = 242
      const s2 = provider.sample()
      assert.strictEqual(s2.stateSince, s1.stateSince)
      assert.strictEqual(s2.awaySince, s1.awaySince)
    } finally {
      Date.now = realNow
    }
  })

  await test('状态未变化时不重复产生变化事件', async () => {
    const { provider, changes } = make({ idleTime: 0 })
    await provider.start()
    try {
      const before = changes.length
      provider.sample()
      provider.sample()
      assert.strictEqual(changes.length, before, '状态未变不应再发 change')
      assert.strictEqual(provider.health().samples >= 3, true)
    } finally {
      await provider.stop()
    }
  })

  await test('lock-screen 立即判定 locked，锁屏事件时间即状态起点', async () => {
    const { provider, monitor, changes } = make({ idleTime: 2 })
    await provider.start()
    try {
      monitor.emit('lock-screen')
      const last = changes[changes.length - 1]
      assert.strictEqual(last.sample.state, STATES.LOCKED)
      assert.strictEqual(last.sample.source, IDLE_SOURCES.LOCK)
      assert.ok(Math.abs(last.sample.stateSince - last.sample.timestamp) <= 50)
      assert.strictEqual(provider.health().locked, true)
    } finally {
      await provider.stop()
    }
  })

  await test('locked 优先级高于 idle：锁屏用自身事件时间，离开起点沿用 idle 起点', async () => {
    const clock = installClock()
    try {
      const { provider, monitor, changes } = make({ idleTime: 0 })
      await provider.start()
      try {
        clock.advance(181000)
        monitor.idleTime = 181
        const idle = provider.sample()
        assert.strictEqual(idle.state, STATES.IDLE)
        assert.strictEqual(idle.stateSince, clock.now() - 181000, 'idle 起点应回溯到最后输入')
        assert.strictEqual(idle.awaySince, idle.stateSince, '离开起点 = 空闲起点')
        const awayStart = idle.awaySince

        clock.advance(5000)
        const lockAt = clock.now()
        monitor.emit('lock-screen')
        const locked = changes[changes.length - 1].sample
        assert.strictEqual(locked.state, STATES.LOCKED)
        assert.strictEqual(locked.stateSince, lockAt, 'locked 起点必须是锁屏事件时间')
        assert.ok(locked.stateSince > idle.stateSince, 'locked 起点不得被改写成 idle 起点')
        assert.strictEqual(locked.awaySince, awayStart, '连续离开起点应保持不变')
      } finally {
        await provider.stop()
      }
    } finally {
      clock.restore()
    }
  })

  await test('unlock 后重新检测：仍无输入时保持 idle，不直接判 active', async () => {
    const { provider, monitor, changes } = make({ idleTime: 5 })
    await provider.start()
    try {
      monitor.emit('lock-screen')
      const lockedSample = changes[changes.length - 1].sample
      monitor.idleTime = 260 // 锁屏期间没有输入
      monitor.emit('unlock-screen')
      const last = changes[changes.length - 1]
      assert.strictEqual(provider.health().locked, false)
      assert.strictEqual(last.sample.state, STATES.IDLE, '解锁后无输入应为 idle')
      assert.strictEqual(last.sample.source, IDLE_SOURCES.UNLOCK)
      assert.strictEqual(last.sample.stateSince, last.sample.timestamp, 'idle 起点 = 解锁检测时刻')
      assert.ok(last.sample.stateSince >= lockedSample.stateSince, 'idle 起点不得早于锁屏段起点')
      assert.strictEqual(last.sample.awaySince, lockedSample.awaySince, '仍在同一段离开中')
      assert.strictEqual(provider.health().awaitingRecheck, false)
      assert.strictEqual(provider.health().rechecks, 1)
      monitor.idleTime = 0
      assert.strictEqual(provider.sample().state, STATES.ACTIVE)
    } finally {
      await provider.stop()
    }
  })

  await test('suspend 判定 sleep，且 sleep 优先级高于 locked', async () => {
    const { provider, monitor, changes } = make({ idleTime: 1 })
    await provider.start()
    try {
      monitor.emit('lock-screen')
      assert.strictEqual(changes[changes.length - 1].sample.state, STATES.LOCKED)
      monitor.emit('suspend')
      const sleepSample = changes[changes.length - 1].sample
      assert.strictEqual(sleepSample.state, STATES.SLEEP)
      assert.strictEqual(sleepSample.idleSeconds, null, 'sleep 期间不读空闲秒数')
      assert.strictEqual(provider.health().sleeping, true)
    } finally {
      await provider.stop()
    }
  })

  await test('resume 后重新检测系统状态，不直接判 active', async () => {
    const { provider, monitor, changes } = make({ idleTime: 1 })
    await provider.start()
    try {
      monitor.emit('suspend')
      monitor.idleTime = 900 // 睡眠期间算作长时间无输入
      monitor.emit('resume')
      const last = changes[changes.length - 1]
      assert.strictEqual(last.sample.state, STATES.IDLE)
      assert.strictEqual(last.sample.source, IDLE_SOURCES.RESUME)
      assert.strictEqual(provider.health().sleeping, false)
      assert.strictEqual(provider.health().awaitingRecheck, false)
      // 用户立刻有输入后才允许 active
      monitor.idleTime = 0
      assert.strictEqual(provider.sample().state, STATES.ACTIVE)
    } finally {
      await provider.stop()
    }
  })

  await test('resume 后检测失败返回 unknown，并保持待复查标记', async () => {
    const { provider, monitor } = make({ idleTime: 1 })
    await provider.start()
    try {
      monitor.emit('suspend')
      monitor.failIdleTime = true
      monitor.emit('resume')
      const h = provider.health()
      assert.strictEqual(h.state, STATES.UNKNOWN)
      assert.strictEqual(h.awaitingRecheck, true)
      assert.strictEqual(h.lastError, 'GetLastInputInfo failed')
    } finally {
      await provider.stop()
    }
  })

  await test('完整链路 active → idle → locked → unlock → active：时间戳与离开起点', async () => {
    const clock = installClock()
    try {
      const { provider, monitor } = make({ idleTime: 0 })
      await provider.start()
      try {
        const t0 = clock.now()
        const s0 = provider.sample()
        assert.strictEqual(s0.state, STATES.ACTIVE)
        assert.strictEqual(s0.stateSince, t0)
        assert.strictEqual(s0.awaySince, null)

        clock.advance(200000)
        monitor.idleTime = 200
        const s1 = provider.sample()
        assert.strictEqual(s1.state, STATES.IDLE)
        assert.strictEqual(s1.stateSince, t0, '空闲起点 = 最后一次输入时间')
        assert.strictEqual(s1.awaySince, t0)

        clock.advance(30000)
        const lockAt = clock.now()
        monitor.emit('lock-screen')
        const s2 = provider.health().last
        assert.strictEqual(s2.state, STATES.LOCKED)
        assert.strictEqual(s2.stateSince, lockAt, 'locked 起点 = 锁屏事件时间')
        assert.strictEqual(s2.awaySince, t0, '锁屏不打断连续离开时段')

        clock.advance(60000)
        const unlockAt = clock.now()
        monitor.idleTime = 290
        monitor.emit('unlock-screen')
        const s3 = provider.health().last
        assert.strictEqual(s3.state, STATES.IDLE, '解锁后无输入仍为 idle')
        assert.strictEqual(s3.source, IDLE_SOURCES.UNLOCK)
        assert.strictEqual(s3.stateSince, unlockAt, '解锁后的 idle 从解锁时刻开始，不与锁屏区间重叠')
        assert.strictEqual(s3.awaySince, t0, '解锁后仍在同一段离开中')

        clock.advance(10000)
        monitor.idleTime = 0
        const s4 = provider.sample()
        assert.strictEqual(s4.state, STATES.ACTIVE)
        assert.strictEqual(s4.stateSince, clock.now())
        assert.strictEqual(s4.awaySince, null, '回到 active 后连续离开时段结束')
        assert.strictEqual(provider.health().awaySince, null)
      } finally {
        await provider.stop()
      }
    } finally {
      clock.restore()
    }
  })

  await test('active → sleep → resume：sleep 用事件时间，唤醒不直接 active', async () => {
    const clock = installClock()
    try {
      const { provider, monitor, changes } = make({ idleTime: 0 })
      await provider.start()
      try {
        provider.sample()
        clock.advance(60000)
        const sleepAt = clock.now()
        monitor.emit('suspend')
        const sleep = changes[changes.length - 1].sample
        assert.strictEqual(sleep.state, STATES.SLEEP)
        assert.strictEqual(sleep.stateSince, sleepAt)
        assert.strictEqual(sleep.awaySince, sleepAt)

        clock.advance(600000)
        monitor.idleTime = 660
        monitor.emit('resume')
        const idle = changes[changes.length - 1].sample
        assert.strictEqual(idle.state, STATES.IDLE, '唤醒后按系统读数判 idle')
        assert.strictEqual(idle.stateSince, clock.now(), 'idle 起点为唤醒检测时刻，不与 sleep 区间重叠')
        assert.ok(idle.stateSince >= sleep.stateSince, '状态起点不倒退')
        assert.strictEqual(idle.awaySince, sleepAt, 'sleep → idle 属于同一段离开')

        clock.advance(5000)
        monitor.idleTime = 0
        const active = provider.sample()
        assert.strictEqual(active.state, STATES.ACTIVE)
        assert.strictEqual(active.awaySince, null)
        assert.ok(active.stateSince >= idle.stateSince)
      } finally {
        await provider.stop()
      }
    } finally {
      clock.restore()
    }
  })

  await test('idle → sleep → resume：各自起点独立，离开起点保持', async () => {
    const clock = installClock()
    try {
      const { provider, monitor, changes } = make({ idleTime: 0 })
      await provider.start()
      try {
        const t0 = clock.now()
        clock.advance(200000)
        monitor.idleTime = 200
        const idle = provider.sample()
        assert.strictEqual(idle.stateSince, t0)
        assert.strictEqual(idle.awaySince, t0)

        clock.advance(10000)
        const sleepAt = clock.now()
        monitor.emit('suspend')
        const sleep = changes[changes.length - 1].sample
        assert.strictEqual(sleep.state, STATES.SLEEP)
        assert.strictEqual(sleep.stateSince, sleepAt, 'sleep 起点 = suspend 事件时间')
        assert.strictEqual(sleep.awaySince, t0, '离开起点不因 idle→sleep 改变')

        clock.advance(300000)
        monitor.idleTime = 510
        monitor.emit('resume')
        const back = changes[changes.length - 1].sample
        assert.strictEqual(back.state, STATES.IDLE)
        assert.strictEqual(back.stateSince, clock.now(), 'resume 后 idle 从此刻开始')
        assert.ok(back.stateSince > sleep.stateSince, '状态起点不倒退')
        assert.strictEqual(back.awaySince, t0)
      } finally {
        await provider.stop()
      }
    } finally {
      clock.restore()
    }
  })

  await test('锁屏已确认时检测失败不降级为 unknown', async () => {
    const { provider, monitor } = make({ idleTime: 2 })
    await provider.start()
    try {
      monitor.emit('lock-screen')
      const lockedAt = provider.health().last.stateSince
      monitor.failIdleTime = true
      const s = provider.sample()
      assert.strictEqual(s.state, STATES.LOCKED, '已确认的锁屏不能被 unknown 覆盖')
      assert.strictEqual(s.stateSince, lockedAt, '状态起点保持不变')
      assert.strictEqual(s.source, IDLE_SOURCES.POLL, '来源不应被标记为读取失败')
      let h = provider.health()
      assert.strictEqual(h.failures, 1)
      assert.strictEqual(h.lastError, 'GetLastInputInfo failed')
      assert.strictEqual(h.state, STATES.LOCKED)
      // 解锁后读数仍失败：没有已确认状态，此时才降级 unknown
      monitor.emit('unlock-screen')
      assert.strictEqual(provider.health().state, STATES.UNKNOWN)
      monitor.failIdleTime = false
      monitor.idleTime = 0
      assert.strictEqual(provider.sample().state, STATES.ACTIVE)
      h = provider.health()
      assert.strictEqual(h.consecutiveFailures, 0)
      assert.strictEqual(h.lastError, null)
    } finally {
      await provider.stop()
    }
  })

  await test('系统枚举报告 locked 时空闲秒数读取失败仍判 locked', () => {
    const { provider, monitor } = make({ idleTime: 0, idleState: 'locked' })
    monitor.failIdleTime = true
    const s = provider.sample()
    assert.strictEqual(s.state, STATES.LOCKED)
    assert.strictEqual(s.idleSeconds, null)
    assert.strictEqual(s.source, IDLE_SOURCES.POLL)
    assert.strictEqual(provider.health().failures, 1)
    assert.strictEqual(provider.health().lastError, 'GetLastInputInfo failed')
  })

  await test('locked 已确认且 monitor 不可用时仍保持 locked', async () => {
    const { provider, monitor, changes } = make({ idleTime: 0 })
    await provider.start()
    try {
      monitor.emit('lock-screen')
      const locked = changes[changes.length - 1].sample
      assert.strictEqual(locked.state, STATES.LOCKED)
      // 模拟运行中 powerMonitor 失效（Electron 极端情况）
      provider._monitor = null
      const s = provider.sample()
      assert.strictEqual(s.state, STATES.LOCKED, '已确认锁屏不能被 monitor 不可用覆盖')
      assert.strictEqual(s.stateSince, locked.stateSince, '状态起点保持不变')
      assert.strictEqual(s.idleSeconds, null)
      assert.strictEqual(s.source, IDLE_SOURCES.POLL)
      const h = provider.health()
      assert.strictEqual(h.monitorAvailable, false)
      assert.strictEqual(h.failures, 1)
      assert.ok(h.lastError && h.lastError.includes('powerMonitor'), `lastError=${h.lastError}`)
    } finally {
      await provider.stop()
    }
    // 无 monitor 时 stop 不应抛错，且原 monitor 的监听器必须被清空
    assert.strictEqual(provider.health().running, false)
    for (const ev of POWER_EVENTS) {
      assert.strictEqual(monitor.listenerCount(ev), 0, `${ev} 监听器必须被清理`)
    }
    assert.strictEqual(provider.health().listeners, 0)
  })

  await test('monitor 丢失后 stop 仍能清理监听器，恢复后可重新注册', async () => {
    const { provider, monitor } = make({ idleTime: 0 })
    assert.strictEqual(provider._attachedMonitor, null)
    await provider.start()
    try {
      assert.strictEqual(provider.health().listeners, 4)
      provider._monitor = null // 模拟 monitor 引用丢失
      assert.strictEqual(provider.health().monitorAvailable, false)
      assert.strictEqual(provider.health().listeners, 4, '仍应反映真实挂载数')
      await provider.stop()
      for (const ev of POWER_EVENTS) {
        assert.strictEqual(monitor.listenerCount(ev), 0, `${ev} 必须被清理`)
      }
      assert.strictEqual(provider.health().listeners, 0)
      assert.strictEqual(provider._attachedMonitor, null, '清理完成后应释放引用')
    } finally {
      await provider.stop()
    }

    // monitor 恢复后重新注册，仍然只有一份监听器
    provider._monitor = monitor
    await provider.start()
    try {
      for (const ev of POWER_EVENTS) {
        assert.strictEqual(monitor.listenerCount(ev), 1, `${ev} 恢复后应只有 1 个监听器`)
      }
    } finally {
      await provider.stop()
    }
    for (const ev of POWER_EVENTS) {
      assert.strictEqual(monitor.listenerCount(ev), 0, `${ev} 再次 stop 后应清空`)
    }
    assert.strictEqual(provider._attachedMonitor, null)
  })

  await test('unlock 无输入先 active 再 idle：起点不倒退、区间不重叠', async () => {
    const clock = installClock()
    try {
      const { provider, monitor, changes } = make({ idleTime: 5 })
      await provider.start()
      try {
        provider.sample()
        clock.advance(10000)
        monitor.emit('lock-screen')
        const locked = changes[changes.length - 1].sample
        clock.advance(20000)
        monitor.idleTime = 1 // 解锁瞬间系统可能先报“刚有输入”
        monitor.emit('unlock-screen')
        const active = changes[changes.length - 1].sample
        assert.strictEqual(active.state, STATES.ACTIVE, '解锁后可能先判 active')
        assert.ok(active.stateSince >= locked.stateSince, 'active 起点不早于锁屏段')

        clock.advance(200000)
        monitor.idleTime = 250 // 回溯点会落到上一段 active 起点之前
        const idle = provider.sample()
        assert.strictEqual(idle.state, STATES.IDLE)
        assert.strictEqual(idle.stateSince, active.stateSince, 'idle 回溯不得早于上一段 active 起点')
        assert.ok(idle.timestamp - idle.stateSince <= 250000)
        assert.strictEqual(idle.awaySince, idle.stateSince)
        const ts = provider.recentTransitions(10)
        for (let i = 1; i < ts.length; i++) {
          assert.ok(ts[i].stateSince >= ts[i - 1].stateSince, `第 ${i} 段起点倒退`)
        }
      } finally {
        await provider.stop()
      }
    } finally {
      clock.restore()
    }
  })

  await test('idle → unknown → idle：awaySince 连续，且不覆盖 unknown 区间', async () => {
    const clock = installClock()
    try {
      const { provider, monitor } = make({ idleTime: 0 })
      await provider.start()
      try {
        clock.advance(200000)
        monitor.idleTime = 200
        const idle0 = provider.sample()
        assert.strictEqual(idle0.state, STATES.IDLE)
        const awayStart = idle0.awaySince
        assert.strictEqual(awayStart, idle0.stateSince)

        clock.advance(10000)
        const unknownAt = clock.now()
        monitor.failIdleTime = true
        const unknown = provider.sample()
        assert.strictEqual(unknown.state, STATES.UNKNOWN)
        assert.strictEqual(unknown.stateSince, unknownAt)
        assert.strictEqual(unknown.awaySince, awayStart, 'unknown 不打断离开链')

        clock.advance(10000)
        monitor.failIdleTime = false
        monitor.idleTime = 220 // 回溯点早于 unknown 区间
        const idle1 = provider.sample()
        assert.strictEqual(idle1.state, STATES.IDLE)
        assert.strictEqual(idle1.stateSince, unknownAt, 'idle 不得回溯覆盖 unknown 区间')
        assert.strictEqual(idle1.awaySince, awayStart, 'awaySince 保持连续')
        assert.strictEqual(provider.health().awaySince, awayStart)

        const ts = provider.recentTransitions(10)
        assert.deepStrictEqual(ts.map((t) => t.state), ['active', 'idle', 'unknown', 'idle'])
        for (let i = 1; i < ts.length; i++) {
          assert.ok(ts[i].stateSince >= ts[i - 1].stateSince, `第 ${i} 段起点倒退`)
        }
        assert.strictEqual(ts[0].awaySince, null)
        assert.strictEqual(ts[ts.length - 1].awaySince, awayStart)
      } finally {
        await provider.stop()
      }
    } finally {
      clock.restore()
    }
  })

  await test('事件监听部分注册失败时回滚，故障消失后可重新注册', async () => {
    const monitor = new FlakyPowerMonitor({ idleTime: 0, failOnEvent: 'suspend' })
    const provider = new IdleProvider({
      powerMonitor: monitor,
      pollIntervalMs: 1000,
      logger: { info() {}, warn() {}, error() {} }
    })
    await provider.start()
    try {
      for (const ev of POWER_EVENTS) {
        assert.strictEqual(monitor.listenerCount(ev), 0, `${ev} 不应残留监听器`)
      }
      assert.deepStrictEqual(
        monitor.removed.slice().sort(),
        ['lock-screen', 'unlock-screen'],
        '已注册的两个监听器必须被实际移除'
      )
      const h = provider.health()
      assert.strictEqual(h.attached, false)
      assert.strictEqual(h.listeners, 0)
      assert.ok(h.monitorError && h.monitorError.includes('监听注册失败'), `monitorError=${h.monitorError}`)
      // 事件通道不可用，但轮询仍能判定
      assert.strictEqual(provider.sample().state, STATES.ACTIVE)
    } finally {
      await provider.stop()
    }

    monitor.failOnEvent = null
    await provider.start()
    try {
      for (const ev of POWER_EVENTS) {
        assert.strictEqual(monitor.listenerCount(ev), 1, `${ev} 重启后应恢复 1 个监听器`)
      }
      const h = provider.health()
      assert.strictEqual(h.attached, true)
      assert.strictEqual(h.monitorError, null, '注册成功后不应残留历史错误')
    } finally {
      await provider.stop()
    }
  })

  await test('连续变化的时间戳不倒退、状态区间不重叠', async () => {
    const clock = installClock()
    try {
      const { provider, monitor } = make({ idleTime: 0 })
      await provider.start()
      try {
        clock.advance(190000)
        monitor.idleTime = 190
        provider.sample()
        clock.advance(10000)
        monitor.emit('lock-screen')
        clock.advance(20000)
        monitor.emit('suspend')
        clock.advance(400000)
        monitor.idleTime = 600
        monitor.emit('resume') // 仍在锁屏：保持 locked，不新增状态变化
        clock.advance(1000)
        monitor.emit('unlock-screen') // → idle
        clock.advance(3000)
        monitor.idleTime = 0
        provider.sample() // → active

        const ts = provider.recentTransitions(20)
        assert.deepStrictEqual(
          ts.map((t) => t.state),
          ['active', 'idle', 'locked', 'sleep', 'locked', 'idle', 'active']
        )
        for (let i = 0; i < ts.length; i++) {
          assert.ok(ts[i].stateSince <= ts[i].detectedAt, `第 ${i} 段 stateSince 晚于检测时间`)
          if (i > 0) {
            assert.ok(ts[i].stateSince >= ts[i - 1].stateSince, `第 ${i} 段 stateSince 倒退`)
          }
        }
        // 离开起点：同一段离开内保持不变，新一段离开不会早于上一段
        let lastAway = -Infinity
        for (const t of ts) {
          if (t.awaySince == null) continue
          assert.ok(t.awaySince >= lastAway)
          lastAway = t.awaySince
        }
        assert.strictEqual(ts[0].awaySince, null)
        assert.strictEqual(ts[ts.length - 1].awaySince, null)
      } finally {
        await provider.stop()
      }
    } finally {
      clock.restore()
    }
  })

  await test('检测异常返回 unknown，恢复后重新判定 active', () => {
    const { provider, monitor, changes } = make({ idleTime: 0 })
    assert.strictEqual(provider.sample().state, STATES.ACTIVE)
    monitor.failIdleTime = true
    const s = provider.sample()
    assert.strictEqual(s.state, STATES.UNKNOWN)
    assert.strictEqual(s.idleSeconds, null)
    assert.strictEqual(s.source, IDLE_SOURCES.ERROR)
    let h = provider.health()
    assert.strictEqual(h.failures, 1)
    assert.strictEqual(h.consecutiveFailures, 1)
    assert.ok(h.lastError)
    // 第二次失败继续累加，但仍不得抛出
    provider.sample()
    h = provider.health()
    assert.strictEqual(h.failures, 2)
    monitor.failIdleTime = false
    const back = provider.sample()
    assert.strictEqual(back.state, STATES.ACTIVE)
    h = provider.health()
    assert.strictEqual(h.consecutiveFailures, 0)
    assert.strictEqual(h.lastError, null)
    assert.strictEqual(changes[changes.length - 1].sample.state, STATES.ACTIVE)
  })

  await test('getSystemIdleState 单独失败时降级为按秒数判定', () => {
    const { provider, monitor } = make({ idleTime: 200 })
    monitor.failIdleState = true
    const s = provider.sample()
    assert.strictEqual(s.state, STATES.IDLE)
    assert.strictEqual(provider.health().idleStateErrors, 1)
    assert.strictEqual(provider.health().failures, 0)
  })

  await test('powerMonitor 不可用：start 不抛，采样恒为 unknown', async () => {
    const { provider, changes } = make({ monitor: null })
    await provider.start()
    try {
      const h = provider.health()
      assert.strictEqual(h.monitorAvailable, false)
      assert.ok(h.monitorError)
      assert.strictEqual(h.ok, false)
      assert.strictEqual(h.state, STATES.UNKNOWN)
      assert.strictEqual(changes.length, 0, 'unknown→unknown 不算状态变化')
      assert.strictEqual(provider.sample().state, STATES.UNKNOWN)
    } finally {
      await provider.stop()
    }
  })

  await test('paused 优先级最高：锁屏/睡眠/检测失败都不改变 paused', async () => {
    const { provider, monitor, changes } = make({ idleTime: 0 })
    await provider.start()
    try {
      provider.pause('user-away')
      assert.strictEqual(changes[changes.length - 1].sample.state, STATES.PAUSED)
      assert.strictEqual(changes[changes.length - 1].sample.source, IDLE_SOURCES.PAUSED)
      monitor.emit('lock-screen')
      monitor.emit('suspend')
      monitor.failIdleTime = true
      assert.strictEqual(provider.sample().state, STATES.PAUSED)
      monitor.emit('resume') // 恢复事件也不能盖掉 paused
      assert.strictEqual(provider.sample().state, STATES.PAUSED)
      assert.strictEqual(provider.health().pauseReason, 'user-away')
      // 取消暂停后必须重新检测：锁屏已由事件确认，仍是 locked，不落回 active
      const h = provider.unpause()
      assert.strictEqual(h.state, STATES.LOCKED)
      assert.strictEqual(h.lastError, 'GetLastInputInfo failed', '读数失败应被记录')
      // 解锁后读数仍失败：此时没有已确认状态，才降级 unknown
      monitor.emit('unlock-screen')
      assert.strictEqual(provider.health().state, STATES.UNKNOWN)
      monitor.failIdleTime = false
      monitor.idleTime = 0
      assert.strictEqual(provider.sample().state, STATES.ACTIVE)
      assert.strictEqual(provider.health().awaySince, null)
    } finally {
      await provider.stop()
    }
  })

  await test('stop 清理全部监听器与定时器，且可重复启停', async () => {
    const { provider, monitor } = make({ idleTime: 0, pollIntervalMs: 250 })
    await provider.start()
    for (const ev of POWER_EVENTS) {
      assert.strictEqual(monitor.listenerCount(ev), 1, `${ev} 应有 1 个监听器`)
    }
    assert.strictEqual(provider.health().listeners, 4)
    const before = provider.health().samples
    await sleep(700)
    assert.ok(provider.health().samples > before, '运行期间应周期采样')

    await provider.stop()
    for (const ev of POWER_EVENTS) {
      assert.strictEqual(monitor.listenerCount(ev), 0, `${ev} 监听器应被移除`)
    }
    assert.strictEqual(provider.health().listeners, 0)
    assert.strictEqual(provider.health().running, false)
    const stopped = provider.health().samples
    await sleep(700)
    assert.strictEqual(provider.health().samples, stopped, 'stop 后不应继续采样')

    // 重新启动不应重复叠加监听器
    await provider.start()
    for (const ev of POWER_EVENTS) {
      assert.strictEqual(monitor.listenerCount(ev), 1, `${ev} 重启后仍应只有 1 个监听器`)
    }
    await provider.stop()
    for (const ev of POWER_EVENTS) {
      assert.strictEqual(monitor.listenerCount(ev), 0, `${ev} 第二轮 stop 后应清空`)
    }
    assert.strictEqual(provider.health().listeners, 0)
  })

  await test('stop 会清除 locked/sleep 标记，重启后不残留', async () => {
    const { provider, monitor, changes } = make({ idleTime: 0 })
    await provider.start()
    monitor.emit('suspend')
    assert.strictEqual(provider.health().sleeping, true)
    await provider.stop()
    await provider.start()
    try {
      const h = provider.health()
      assert.strictEqual(h.sleeping, false)
      assert.strictEqual(h.locked, false)
      assert.strictEqual(changes[changes.length - 1].sample.state, STATES.ACTIVE)
    } finally {
      await provider.stop()
    }
  })

  await test('周期采样：默认 2 秒间隔，间隔有下限，阈值正确传给系统接口', async () => {
    const def = make({}).provider
    assert.strictEqual(def.pollIntervalMs, DEFAULT_POLL_INTERVAL_MS)
    assert.strictEqual(def.pollIntervalMs, 2000)
    // 过小的间隔被抬到下限，避免空转
    const { provider, monitor } = make({ idleTime: 0, pollIntervalMs: 50 })
    assert.strictEqual(provider.pollIntervalMs, 250)
    await provider.start()
    try {
      const before = provider.health().samples
      await sleep(700)
      assert.ok(provider.health().samples - before >= 2, `应周期采样，实际增量 ${provider.health().samples - before}`)
      assert.strictEqual(monitor.thresholdSeen, DEFAULT_ACTIVE_THRESHOLD_SECONDS)
    } finally {
      await provider.stop()
    }
  })

  await test('health 暴露关键字段，recentTransitions 可回溯变化', async () => {
    const { provider, monitor } = make({ idleTime: 0 })
    await provider.start()
    try {
      monitor.idleTime = 400
      provider.sample()
      const h = provider.health()
      for (const k of [
        'ok',
        'running',
        'state',
        'stateSince',
        'awaySince',
        'idleSeconds',
        'thresholdSeconds',
        'pollIntervalMs',
        'monitorAvailable',
        'listeners',
        'paused',
        'locked',
        'sleeping',
        'samples',
        'changes',
        'failures',
        'lastError',
        'last',
        'transitions'
      ]) {
        assert.ok(Object.prototype.hasOwnProperty.call(h, k), `health 缺少字段 ${k}`)
      }
      assert.strictEqual(h.state, STATES.IDLE)
      assert.strictEqual(h.ok, true)
      const t = provider.recentTransitions(5)
      assert.ok(t.length >= 2)
      assert.strictEqual(t[t.length - 1].state, STATES.IDLE)
      assert.strictEqual(t[t.length - 1].previousState, STATES.ACTIVE)
    } finally {
      await provider.stop()
    }
  })

  await test('sample 可独立调用（未 start）也不抛错', () => {
    const { provider } = make({ idleTime: 10 })
    const s = provider.sample()
    assert.strictEqual(s.state, STATES.ACTIVE)
    assert.strictEqual(provider.health().running, false)
  })

  // ---------- 汇总 ----------

  const passed = results.filter((r) => r.ok).length
  const failed = results.length - passed
  console.log('')
  console.log(`IdleProvider 测试：${passed}/${results.length} 通过${failed ? `，${failed} 失败` : ''}`)
  if (failed) {
    for (const r of results) {
      if (!r.ok) console.log(`  × ${r.name} → ${r.error && r.error.message}`)
    }
    process.exitCode = 1
  }
}

main().catch((e) => {
  console.log('测试运行异常:', e && e.stack)
  process.exitCode = 1
})
