'use strict'

// BrowserProbeClient 进程生命周期测试（模拟子进程，不启动真实 browser-probe.exe）
//
// 覆盖：重复启动、旧进程未退出时的替换、迟到 exit/stdout、kill 延迟、
// 连续 probe 超时、异常退出自动重启、握手超时、spawn 失败、stop 清理。

const assert = require('assert')
const { EventEmitter } = require('events')
const { BrowserProbeClient } = require('../browser/browser-probe-client')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond, timeoutMs = 1000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    if (cond()) return true
    await sleep(5)
  }
  return cond()
}

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} }

class FakeProc extends EventEmitter {
  constructor(id, cfg) {
    super()
    this.id = id
    this.pid = cfg.pid === undefined ? 10000 + id : cfg.pid
    this.killed = false
    this.exitCode = null
    this.signalCode = null
    this.writes = []
    const stream = () => Object.assign(new EventEmitter(), { setEncoding() {} })
    this.stdout = stream()
    this.stderr = stream()
    this.stdin = {
      write: (data) => {
        this.writes.push(String(data))
        let msg = null
        try {
          msg = JSON.parse(String(data).trim())
        } catch (_) {
          return true
        }
        if (msg.cmd === 'shutdown' && cfg.shutdownExits) {
          setTimeout(() => this.exit(0, null), cfg.shutdownDelayMs)
        }
        if (msg.cmd === 'probe' && cfg.autoReply) {
          setTimeout(() => this.reply(msg.id, { ok: true, value: 'https://example.com/', ms: 3 }), 2)
        }
        return true
      }
    }
    if (cfg.autoHello) setTimeout(() => this.hello(), cfg.helloDelayMs)
  }

  hello(extra = {}) {
    if (this.exitCode !== null || this.signalCode) return
    this.stdout.emit(
      'data',
      JSON.stringify({ type: 'hello', pid: this.pid, il: 'medium', uia: 1, proto: 1, ...extra }) + '\n'
    )
  }

  reply(id, msg) {
    if (this.exitCode !== null || this.signalCode) return
    this.stdout.emit('data', JSON.stringify({ type: 'probe', id, hwnd: 1, ...msg }) + '\n')
  }

  kill() {
    this.killed = true
    if (this.exitCode !== null) return true
    if (this.cfg.killDelayMs > 0) setTimeout(() => this.exit(0, 'SIGTERM'), this.cfg.killDelayMs)
    else this.exit(0, 'SIGTERM')
    return true
  }

  exit(code = 1, signal = null) {
    if (this.exitCode !== null || this.signalCode) return
    this.exitCode = code
    this.signalCode = signal
    this.emit('exit', code, signal)
  }
}

function createEnv(overrides = {}) {
  const cfg = Object.assign(
    {
      autoHello: true,
      helloDelayMs: 1,
      autoReply: false,
      killDelayMs: 0,
      shutdownExits: true,
      shutdownDelayMs: 5,
      handshakeTimeoutMs: 500,
      requestTimeoutMs: 100
    },
    overrides
  )
  const procs = []
  let seq = 0
  const spawn = () => {
    seq += 1
    const p = new FakeProc(seq, cfg)
    p.cfg = cfg
    procs.push(p)
    return p
  }
  const client = new BrowserProbeClient({
    exePath: 'C:/fake/browser-probe.exe',
    logger: silentLogger,
    handshakeTimeoutMs: cfg.handshakeTimeoutMs,
    requestTimeoutMs: cfg.requestTimeoutMs,
    restartDelaysMs: [10, 10, 10, 10],
    killWaitMs: 600,
    spawn
  })
  const isAlive = (p) => p.exitCode === null && !p.signalCode
  let maxLive = 0
  const timer = setInterval(() => {
    maxLive = Math.max(maxLive, procs.filter(isAlive).length)
  }, 2)
  timer.unref?.()
  return {
    client,
    procs,
    cfg,
    live: () => procs.filter(isAlive).length,
    maxLive: () => maxLive,
    dispose: () => clearInterval(timer)
  }
}

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

// 1. 并发 start 只启动一个子进程
test('并发 start 只启动一个子进程', async (env) => {
  const [h1, h2, h3] = await Promise.all([env.client.start(), env.client.start(), env.client.start()])
  assert.ok(h1 && h2 && h3, '三次 start 都应完成握手')
  assert.strictEqual(env.procs.length, 1)
  assert.strictEqual(env.client.health().spawns, 1)
  assert.ok(env.client.running)
})

// 2. 已握手后重复 start 不新增进程
test('已握手后重复 start 不新增进程', async (env) => {
  await env.client.start()
  await env.client.start()
  await env.client.start()
  assert.strictEqual(env.procs.length, 1)
})

// 3. 旧进程未退出前不得启动替代进程（kill 延迟）
test('旧进程未退出前不启动替代进程', async (env) => {
  env.cfg.killDelayMs = 120
  await env.client.start()
  const p1 = env.procs[0]
  env.client._safeKill(p1)
  const p = env.client.start()
  await sleep(60)
  assert.strictEqual(p1.exitCode, null, '此时旧进程应仍存活')
  assert.strictEqual(env.procs.length, 1, '旧进程未退出前不得 spawn 新进程')
  await p
  assert.strictEqual(env.procs.length, 2)
  assert.strictEqual(env.client.hello.pid, env.procs[1].pid)
  assert.ok(env.client.running)
})

// 4. 旧进程迟到的 stdout / exit 不得影响新进程引用
test('旧进程迟到的 stdout/exit 不影响新进程', async (env) => {
  await env.client.start()
  const p1 = env.procs[0]
  p1.exit(1)
  await waitFor(() => env.procs.length === 2 && env.client.running)
  const p2 = env.procs[1]
  // 模拟旧进程在退出后仍有迟到消息（缓冲区残留 / 事件排队）
  p1.stdout.emit('data', JSON.stringify({ type: 'hello', pid: 999, il: 'low', uia: 1 }) + '\n')
  p1.emit('exit', 1, null)
  assert.strictEqual(env.client._proc, p2, '新进程引用不得被旧 exit 清空')
  assert.strictEqual(env.client.hello.pid, p2.pid, '旧 hello 不得覆盖新握手')
  assert.ok(env.client.running)
})

// 5. 探测超时只杀当前进程，并在下一轮恢复
test('探测超时后可在下一轮恢复采集', async (env) => {
  await env.client.start()
  const res1 = await env.client.probe(101)
  assert.strictEqual(res1.reason, 'probe-timeout')
  await waitFor(() => env.procs.length === 2 && env.client.running)
  env.cfg.autoReply = true
  const res2 = await env.client.probe(102)
  assert.strictEqual(res2.ok, true)
  assert.strictEqual(res2.value, 'https://example.com/')
  assert.ok(env.live() <= 1)
  assert.ok(env.maxLive() <= 1, `存活进程峰值 ${env.maxLive()} > 1`)
})

// 6. 连续 3 次超时：进程逐个替换，不同时存活
test('连续超时不会并发存活多个进程', async (env) => {
  await env.client.start()
  for (let i = 0; i < 3; i++) {
    const res = await env.client.probe(200 + i)
    assert.strictEqual(res.reason, 'probe-timeout')
  }
  assert.ok(env.procs.length >= 3, '每次超时都应替换进程')
  assert.ok(env.procs.length <= 4, `进程数异常增长：${env.procs.length}`)
  assert.ok(env.maxLive() <= 1, `存活进程峰值 ${env.maxLive()} > 1`)
})

// 7. 异常退出自动重启，握手成功后复位退避计数
test('异常退出后自动重启并复位退避计数', async (env) => {
  await env.client.start()
  const p1 = env.procs[0]
  p1.exit(3)
  await waitFor(() => env.procs.length === 2 && env.client.running)
  assert.strictEqual(env.procs.length, 2)
  assert.strictEqual(env.client._restartAttempt, 0, '握手成功后应复位退避计数')
  assert.strictEqual(env.client.health().restarts, 1)
})

// 8. 多轮异常退出：始终最多一个存活进程
test('多轮重启后始终最多一个存活进程', async (env) => {
  await env.client.start()
  for (let i = 0; i < 4; i++) {
    const before = env.procs.length
    env.client._proc.exit(2)
    await waitFor(() => env.procs.length === before + 1 && env.client.running)
  }
  assert.strictEqual(env.procs.length, 5)
  assert.strictEqual(env.live(), 1)
  assert.ok(env.maxLive() <= 1, `存活进程峰值 ${env.maxLive()} > 1`)
})

// 9. 握手超时：杀进程、不自动重启、下一次 start 可恢复
test('握手超时不残留进程且可恢复', async (env) => {
  env.cfg.autoHello = false
  env.cfg.handshakeTimeoutMs = 60
  const client = new BrowserProbeClient({
    exePath: 'C:/fake/browser-probe.exe',
    logger: silentLogger,
    handshakeTimeoutMs: 60,
    requestTimeoutMs: 100,
    restartDelaysMs: [10],
    killWaitMs: 600,
    spawn: () => {
      const p = new FakeProc(env.procs.length + 1, env.cfg)
      p.cfg = env.cfg
      env.procs.push(p)
      return p
    }
  })
  const err = await client.start().then(
    () => null,
    (e) => e
  )
  assert.ok(err && /握手超时/.test(err.message))
  await waitFor(() => env.live() === 0, 500)
  assert.strictEqual(env.procs.length, 1)
  await sleep(80)
  assert.strictEqual(env.procs.length, 1, '握手失败不得自动重启')
  env.cfg.autoHello = true
  const hello = await client.start()
  assert.ok(hello && hello.pid)
  assert.strictEqual(env.procs.length, 2)
  await client.stop()
})

// 10. spawn 同步抛错：start 拒绝但不崩溃
test('spawn 同步抛错时 start 拒绝且无进程', async () => {
  const client = new BrowserProbeClient({
    exePath: 'C:/fake/browser-probe.exe',
    logger: silentLogger,
    spawn: () => {
      throw new Error('spawn boom')
    }
  })
  const err = await client.start().then(
    () => null,
    (e) => e
  )
  assert.ok(err && /spawn boom/.test(err.message))
  assert.strictEqual(client.running, false)
  await client.stop()
})

// 11. spawn error（ENOENT，无 pid）：握手失败且引用归零
test('spawn error 事件按进程已退出处理', async (env) => {
  env.cfg.pid = undefined
  const client = new BrowserProbeClient({
    exePath: 'C:/fake/browser-probe.exe',
    logger: silentLogger,
    handshakeTimeoutMs: 500,
    spawn: () => {
      const p = new FakeProc(1, { ...env.cfg, autoHello: false, pid: undefined })
      p.cfg = env.cfg
      env.procs.push(p)
      return p
    }
  })
  const pending = client.start().then(
    () => null,
    (e) => e
  )
  await waitFor(() => env.procs.length === 1)
  env.procs[0].emit('error', new Error('spawn ENOENT'))
  const err = await pending
  assert.ok(err && /ENOENT/.test(err.message))
  assert.strictEqual(client._proc, null)
  assert.strictEqual(client.running, false)
  await client.stop()
})

// 12. stop：回执未完成请求、清理定时器、无孤儿、停止后不重启
test('stop 清理完成且停止后不再重启', async (env) => {
  await env.client.start()
  const pending = env.client.probe(300)
  await sleep(10)
  await env.client.stop()
  const res = await pending
  assert.ok(['probe-exited', 'probe-stopped'].includes(res.reason), `实际回执：${res.reason}`)
  assert.strictEqual(env.client.running, false)
  assert.strictEqual(env.client._restartTimer, null)
  assert.ok(env.procs.every((p) => p.exitCode !== null || p.signalCode !== null), 'stop 后不得有存活进程')
  const count = env.procs.length
  await sleep(80)
  assert.strictEqual(env.procs.length, count, '停止后不应再自动重启')
})

// 13. 握手超时 + kill 延迟 200ms：start() 先结束，迟到的 exit 不得触发自动重启
test('握手超时后迟到的 exit 不触发自动重启', async (env) => {
  env.cfg.autoHello = false
  env.cfg.killDelayMs = 200
  const client = new BrowserProbeClient({
    exePath: 'C:/fake/browser-probe.exe',
    logger: silentLogger,
    handshakeTimeoutMs: 50,
    requestTimeoutMs: 100,
    restartDelaysMs: [10],
    killWaitMs: 600,
    spawn: () => {
      const p = new FakeProc(env.procs.length + 1, env.cfg)
      p.cfg = env.cfg
      env.procs.push(p)
      return p
    }
  })
  const err1 = await client.start().then(
    () => null,
    (e) => e
  )
  assert.ok(err1 && /握手超时/.test(err1.message))
  assert.strictEqual(client._proc.__bpNoRestart, true, '握手超时时必须先标记禁止重启')
  await sleep(30) // start() 已结束，但 kill 延迟 200ms，旧进程仍存活
  assert.strictEqual(env.procs.length, 1)
  assert.strictEqual(env.live(), 1)
  await sleep(220) // 迟到的 exit 到达
  assert.strictEqual(env.procs.length, 1, '迟到 exit 不得自动 spawn 新进程')
  assert.strictEqual(env.live(), 0)
  assert.strictEqual(client._proc, null)

  // 连续第二次握手失败：同样不得形成重启循环
  env.cfg.killDelayMs = 0
  const err2 = await client.start().then(
    () => null,
    (e) => e
  )
  assert.ok(err2)
  await sleep(60)
  assert.strictEqual(env.procs.length, 2, '连续握手失败不得自动重启')

  // 正常握手后的异常退出仍能自动恢复
  env.cfg.autoHello = true
  const hello = await client.start()
  assert.ok(hello)
  const before = env.procs.length
  client._proc.exit(1)
  await waitFor(() => env.procs.length === before + 1 && client.running, 1000)
  assert.ok(client.running, '异常退出后应自动恢复')
  await client.stop()
  assert.ok(env.maxLive() <= 1, `存活进程峰值 ${env.maxLive()} > 1`)
})

// 14. 外部信号终结：exitCode 仍为 null 但 signalCode 已置位，必须视为已退出
test('signalCode 置位后 exit 到达：引用清理且只重启一次', async (env) => {
  await env.client.start()
  const p1 = env.client._proc
  p1.signalCode = 'SIGTERM' // signalCode 已置位、exit 事件尚未投递
  assert.strictEqual(env.client._isGone(p1), true)
  assert.strictEqual(env.client.running, false)

  // 显式投递 exit（含一次重复投递）：验证引用清理且不会重复排重启
  p1.emit('exit', null, 'SIGTERM')
  p1.emit('exit', null, 'SIGTERM')
  assert.strictEqual(env.client._proc, null, '旧进程引用必须清理')
  assert.strictEqual(env.client.hello, null)
  assert.strictEqual(env.client.health().restarts, 1, '重复 exit 只允许排一次重启')

  await waitFor(() => env.procs.length === 2 && env.client.running, 1000)
  assert.strictEqual(env.procs.length, 2, '只允许一个替代进程')
  assert.ok(env.maxLive() <= 1, `存活进程峰值 ${env.maxLive()} > 1`)
  await env.client.stop()
  assert.strictEqual(env.client.running, false)
  assert.ok(env.procs.every((p) => p.exitCode !== null || p.signalCode !== null), 'stop 后不得有存活进程')
})

// 15. stop 等待退出超时：保留引用、报告失败、禁止重复 spawn
test('stop 等待退出超时：保留引用并禁止重复启动', async (env) => {
  env.cfg.shutdownExits = false // 进程不响应 shutdown
  env.client.opts.killWaitMs = 100
  // 等待退出的定时器是 unref 的，测试里用显式定时器保持事件循环存活
  const keepAlive = setInterval(() => {}, 50)
  try {
    await env.client.start()
    const p1 = env.client._proc
    p1.kill = () => true // kill 也无效：模拟杀不掉的进程

    const res = await env.client.stop()
    assert.strictEqual(res.ok, false, 'stop 必须报告失败')
    assert.strictEqual(res.reason, 'kill-timeout')
    assert.strictEqual(res.pid, p1.pid)
    assert.strictEqual(env.client._proc, p1, '未确认退出时必须保留进程引用')
    assert.strictEqual(env.client.running, true, '进程仍存活时 running 必须为 true')
    assert.strictEqual(env.client.health().lastError, 'stop-kill-timeout')

    // 排队/隐式路径不得拉起第二个进程
    const r = await env.client.probe(500)
    assert.strictEqual(r.reason, 'probe-stopped')
    assert.strictEqual(env.procs.length, 1, '停止后 probe 不得 spawn 新进程')

    // 旧进程未退出时，显式 start 复用同一进程，绝不重复 spawn
    const again = await env.client.start()
    assert.strictEqual(again.pid, p1.pid, '旧进程仍存活时 start 必须复用同一进程')
    assert.strictEqual(env.procs.length, 1, '旧进程未退出前不得 spawn 替代进程')

    // 进程真正退出后引用清理，并可正常恢复
    p1.exit(0, 'SIGKILL')
    await waitFor(() => env.procs.length === 2 && env.client.running, 1000)
    assert.ok(env.client.running, '进程退出后应能恢复')
    assert.ok(env.maxLive() <= 1, `存活进程峰值 ${env.maxLive()} > 1`)
    const res2 = await env.client.stop()
    assert.strictEqual(res2.ok, true)
    assert.strictEqual(env.client.running, false)
  } finally {
    clearInterval(keepAlive)
  }
})

// 16. stop() 前已排队的 probe：不得在停止后重启进程，显式 start() 仍可恢复
test('stop 后排队中的 probe 不得重启进程，显式 start 仍可恢复', async (env) => {
  await env.client.start()
  const p1 = env.client._proc
  // 第一条请求挂住（原生侧不回执），第二条排在它后面、且排在 stop 之前
  const first = env.client.probe(600, { timeoutMs: 3000 })
  const queued = env.client.probe(601)
  await sleep(10)
  const res = await env.client.stop()
  assert.strictEqual(res.ok, true)
  assert.strictEqual(env.client._proc, null)

  const r1 = await first
  assert.ok(['probe-exited', 'probe-stopped'].includes(r1.reason), `实际回执：${r1.reason}`)
  const r2 = await queued
  assert.strictEqual(r2.reason, 'probe-stopped', '排队请求必须直接回执停止，而不是重启进程')
  assert.strictEqual(env.procs.length, 1, '排队 probe 不得在停止后 spawn 新进程')
  assert.strictEqual(env.client.running, false)

  // 显式 start 仍具备重新启动能力
  const hello = await env.client.start()
  assert.ok(hello && hello.pid, '显式 start 必须能重新握手')
  assert.strictEqual(env.procs.length, 2, '显式 start 应拉起一个新进程')
  assert.strictEqual(env.client.hello.pid, env.procs[1].pid)
  assert.ok(env.client.running)
  await env.client.stop()
})

// ---------- 运行 ----------

process.on('unhandledRejection', (e) => {
  console.log('UNHANDLED-REJECTION', e && e.message)
})
process.on('uncaughtException', (e) => {
  console.log('UNCAUGHT-EXCEPTION', e && e.message)
})

;(async () => {
  let pass = 0
  let fail = 0
  for (const t of tests) {
    const env = createEnv()
    try {
      await t.fn(env)
      console.log(`PASS  ${t.name}`)
      pass += 1
    } catch (e) {
      console.log(`FAIL  ${t.name} → ${e && e.message}`)
      fail += 1
    } finally {
      try {
        await env.client.stop()
      } catch (_) {
        /* ignore */
      }
      env.dispose()
    }
  }
  console.log(`\nbrowser-probe-client 测试：${pass}/${pass + fail} 通过`)
  if (fail > 0) process.exitCode = 1
})()
