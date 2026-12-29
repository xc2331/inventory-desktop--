'use strict'

// browser-probe 客户端：管理原生辅助进程（JSONL over stdin/stdout）。
//
// 职责边界：
//  - 只负责进程生命周期、握手、请求/回执配对、超时与重启；
//  - 不做 URL 判定也不缓存业务结果（那些在 url-parse / url-collector）；
//  - 永不抛同步异常给调用方：probe() 失败时返回 {ok:false,reason,...}。
//
// 生命周期约束（browser-probe 竞态修复）：
//  - 同一时刻最多只有一个有效子进程：新进程必须在旧进程确认退出后才拉起；
//  - 所有进程事件都带身份校验，旧进程迟到的 stdout/exit 不得影响新进程；
//  - 握手成功才复位退避计数；重启定时器全局唯一，启动时先取消；
//  - 超时只杀「本次请求对应的进程」，不再按当前引用误杀新进程；
//  - stop() 未确认进程退出时保留引用并返回 ok=false，禁止重复 spawn；
//  - stop() 之后排队中的 probe 不得隐式拉起进程，只有显式 start() 能恢复。
//
// 协议（proto 1）详见 native/browser-probe/src/main.cpp 顶部注释。

const { spawn } = require('child_process')
const { EventEmitter } = require('events')
const path = require('path')

const DEFAULTS = {
  requestTimeoutMs: 2500, // 单次探测上限（原生侧自身 1.5s 内必回执）
  handshakeTimeoutMs: 5000,
  restartDelaysMs: [400, 1000, 2000, 4000, 8000],
  maxLatencySamples: 200,
  killWaitMs: 3000 // 杀进程后等待其真正退出的上限
}

class BrowserProbeClient extends EventEmitter {
  constructor(options = {}) {
    super()
    this.exePath = options.exePath || BrowserProbeClient.defaultExePath()
    this.logger = options.logger || console
    this.opts = { ...DEFAULTS, ...options }
    // 生产用 child_process.spawn；测试可注入假 spawn，不改变对外接口
    this._spawn = typeof options.spawn === 'function' ? options.spawn : spawn
    this._proc = null
    this._seq = 0
    this._pending = new Map() // id -> { resolve, timer, t0, hwnd, proc }
    this._hello = null
    this._starting = null
    this._chain = Promise.resolve()
    this._restartAttempt = 0
    this._restartTimer = null
    this._stopping = false
    this._helloWaiters = new Map() // proc -> { resolve, reject }
    this._latencies = []
    this._stats = {
      spawns: 0,
      restarts: 0,
      probes: 0,
      ok: 0,
      failed: 0,
      timeouts: 0,
      lastError: null,
      lastReason: null,
      lastLatencyMs: null
    }
  }

  static defaultExePath() {
    return path.join(__dirname, '..', '..', 'native', 'browser-probe', 'bin', 'browser-probe.exe')
  }

  get hello() {
    return this._hello
  }

  get running() {
    return Boolean(this._proc && !this._proc.killed && !this._isGone(this._proc))
  }

  /** 启动并完成握手；重复调用返回同一个 promise */
  start() {
    // 只有显式 start 才解除停止标记：stop() 之后允许调用方主动恢复采集
    this._stopping = false
    return this._ensureStarted()
  }

  /** 需要进程时拉起并握手：不清除停止标记，stop() 之后不得隐式重启 */
  _ensureStarted() {
    if (this.running && this._hello) return Promise.resolve(this._hello)
    if (this._starting) return this._starting
    if (this._stopping) return Promise.reject(new Error('browser-probe 已停止'))
    // 主动启动时取消待执行的退避重启，避免同一次启动被安排两次
    if (this._restartTimer) {
      clearTimeout(this._restartTimer)
      this._restartTimer = null
    }
    this._starting = this._spawnAndHandshake().finally(() => {
      this._starting = null
    })
    return this._starting
  }

  /** 探测某个窗口的地址栏。永不抛出 */
  probe(hwnd, options = {}) {
    const run = async () => {
      // stop() 之后不得由排队中的探测请求隐式拉起子进程（只有显式 start() 才可以）
      if (this._stopping) {
        return { ok: false, reason: 'probe-stopped', hwnd, ms: 0, ts: Date.now() }
      }
      await this._ensureStarted()
      const proc = this._proc
      if (!proc || !this.running) {
        return { ok: false, reason: 'probe-not-running', hwnd, ms: 0, ts: Date.now() }
      }
      const id = ++this._seq
      const timeoutMs = options.timeoutMs || this.opts.requestTimeoutMs
      const payload = JSON.stringify({ cmd: 'probe', id, hwnd, timeoutMs: Math.max(500, timeoutMs - 500) })
      const t0 = Date.now()
      this._stats.probes += 1
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (!this._pending.has(id)) return
          this._pending.delete(id)
          this._stats.timeouts += 1
          this._stats.lastError = 'probe-timeout'
          // 卡死视为不可信：只杀发起本次请求的进程，等它退出后再由下一次 start 拉起替代进程
          this._killAndWait(proc).catch(() => {})
          resolve({ ok: false, reason: 'probe-timeout', hwnd, ms: Date.now() - t0, ts: Date.now() })
        }, timeoutMs)
        this._pending.set(id, { resolve, timer, t0, hwnd, proc })
        try {
          proc.stdin.write(payload + '\n')
        } catch (e) {
          clearTimeout(timer)
          this._pending.delete(id)
          resolve({ ok: false, reason: 'stdin-write-failed', hwnd, ms: Date.now() - t0, ts: Date.now() })
        }
      })
    }
    // 串行化：原生侧本就一次只处理一个请求，这里避免无意义堆积
    const p = this._chain.then(run, run)
    this._chain = p.catch(() => {})
    return p
  }

  /** 优雅关闭；返回 { ok, reason?, pid? }，未确认退出时 ok=false 且保留进程引用 */
  async stop() {
    this._stopping = true
    if (this._restartTimer) {
      clearTimeout(this._restartTimer)
      this._restartTimer = null
    }
    const proc = this._proc
    if (!proc) {
      this._hello = null
      return { ok: true, pid: null }
    }
    try {
      proc.stdin.write('{"cmd":"shutdown"}\n')
    } catch (_) {
      /* ignore */
    }
    let exited = await this._waitExit(proc, 1500)
    if (!exited) exited = await this._killAndWait(proc)
    // 未完成请求统一回执，避免 Promise 悬挂到超时
    for (const [id, entry] of this._pending) {
      if (entry.proc !== proc) continue
      clearTimeout(entry.timer)
      this._pending.delete(id)
      entry.resolve({ ok: false, reason: 'probe-stopped', hwnd: entry.hwnd, ms: Date.now() - entry.t0, ts: Date.now() })
    }
    if (!exited) {
      // 未确认退出：保留引用（禁止重复 spawn）、明确报告失败，交由调用方决定是否重试
      this._stats.lastError = 'stop-kill-timeout'
      this.logger.error?.(`[browser-probe] stop 未能确认进程退出(pid=${proc.pid})，保留引用并禁止重复启动`)
      return { ok: false, reason: 'kill-timeout', pid: proc.pid, running: this.running }
    }
    // 兜底清理：exit 事件可能已被身份校验跳过，这里仍确保引用归零
    if (this._proc === proc) {
      this._proc = null
      this._hello = null
    }
    return { ok: true, pid: proc.pid }
  }

  health() {
    const lats = this._latencies
    const sorted = lats.slice().sort((a, b) => a - b)
    const pick = (q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : null)
    return {
      running: this.running,
      exePath: this.exePath,
      pid: this._hello ? this._hello.pid : null,
      integrity: this._hello ? this._hello.il : null,
      uia: this._hello ? this._hello.uia === 0 : null,
      ...this._stats,
      p50Ms: pick(0.5),
      p95Ms: pick(0.95),
      maxMs: sorted.length ? sorted[sorted.length - 1] : null
    }
  }

  // ---------- 内部 ----------

  /** 启动一个子进程并等待握手；失败时保证不留下存活进程 */
  async _spawnAndHandshake() {
    // 先确认旧进程真正退出，再拉起替代进程：同一时刻最多一个有效进程
    await this._reapCurrent()
    if (this._stopping) throw new Error('browser-probe 已停止')

    let proc
    try {
      proc = this._spawn(this.exePath, ['--verbose'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      })
    } catch (e) {
      this._stats.lastError = e && e.message
      throw e
    }

    this._proc = proc
    this._hello = null
    proc.__bpBuf = ''
    proc.__bpGone = false
    this._stats.spawns += 1
    this._wireProc(proc)

    try {
      return await this._waitHello(proc)
    } catch (e) {
      this._stats.lastError = e && e.message
      // 握手失败：杀掉本进程，并标记为“不自动重启”（由下一次 start 按需拉起）
      proc.__bpNoRestart = true
      this._safeKill(proc)
      throw e
    }
  }

  /** 若有旧进程，必须先确认退出 */
  async _reapCurrent() {
    const proc = this._proc
    if (!proc) return
    if (this._isGone(proc)) {
      if (this._proc === proc) {
        this._proc = null
        this._hello = null
      }
      return
    }
    const exited = await this._killAndWait(proc)
    if (!exited) throw new Error('browser-probe 旧进程未退出，拒绝重复启动')
    if (this._proc === proc) {
      this._proc = null
      this._hello = null
    }
  }

  /** 进程事件绑定：所有回调都携带 proc 身份，供后续校验 */
  _wireProc(proc) {
    try {
      proc.stdout.setEncoding('utf8')
    } catch (_) {
      /* ignore */
    }
    proc.stdout.on('data', (chunk) => this._onStdout(proc, chunk))
    try {
      proc.stderr.setEncoding('utf8')
    } catch (_) {
      /* ignore */
    }
    proc.stderr.on('data', (chunk) => {
      if (proc !== this._proc) return
      const text = String(chunk).trim()
      if (text) this.logger.debug?.('[browser-probe]', text)
    })
    proc.on('error', (e) => this._onProcError(proc, e))
    proc.on('exit', (code, signal) => this._onProcExit(proc, code, signal))
  }

  _onStdout(proc, chunk) {
    // 旧进程迟到的输出一律丢弃，既不污染缓冲也不触发回调
    if (proc !== this._proc) return
    proc.__bpBuf = (proc.__bpBuf || '') + chunk
    let idx
    while ((idx = proc.__bpBuf.indexOf('\n')) >= 0) {
      const line = proc.__bpBuf.slice(0, idx).trim()
      proc.__bpBuf = proc.__bpBuf.slice(idx + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch (_) {
        continue
      }
      this._onMessage(proc, msg)
    }
    if (proc.__bpBuf.length > 1024 * 1024) proc.__bpBuf = '' // 防御：脏数据不无限增长
  }

  _onMessage(proc, msg) {
    // 身份校验：只有当前进程的消息才生效
    if (proc !== this._proc) return
    if (msg.type === 'hello') {
      this._hello = msg
      this._restartAttempt = 0 // 握手成功：退避计数复位，下一轮从最短间隔开始
      this.emit('hello', msg)
      const waiter = this._helloWaiters.get(proc)
      if (waiter) {
        this._helloWaiters.delete(proc)
        waiter.resolve(msg)
      }
      if (msg.il === 'low') {
        // 低完整性进程会被 UIPI 拦住，读不到浏览器控件树：这是实测踩过的坑
        this.logger.error?.(
          '[browser-probe] 进程完整性过低(il=low)，无法读取浏览器地址栏；请用 icacls 提升为 Medium 或换目录运行'
        )
        this.emit('integrity-warning', msg)
      }
      return
    }
    if (msg.type === 'bye') {
      this.logger.debug?.('[browser-probe] bye', msg.reason)
      return
    }
    if (msg.type !== 'probe') return
    const entry = this._pending.get(msg.id)
    if (!entry || entry.proc !== proc) return
    this._pending.delete(msg.id)
    clearTimeout(entry.timer)
    const ms = typeof msg.ms === 'number' ? msg.ms : Date.now() - entry.t0
    this._stats.lastLatencyMs = ms
    this._latencies.push(ms)
    if (this._latencies.length > this.opts.maxLatencySamples) this._latencies.shift()
    if (msg.ok) {
      this._stats.ok += 1
    } else {
      this._stats.failed += 1
      this._stats.lastReason = msg.reason || null
    }
    entry.resolve({ ...msg, hwnd: entry.hwnd })
  }

  _onProcError(proc, e) {
    if (proc !== this._proc) return
    this._stats.lastError = e && e.message
    this._rejectHelloWaiter(proc, e)
    // spawn 失败（如 ENOENT）不会再触发 exit：按已退出处理，避免“假存活”
    if (!proc.pid) this._onProcExit(proc, null, null)
  }

  _onProcExit(proc, code, signal) {
    if (proc.__bpGone) return
    proc.__bpGone = true
    // 该进程的握手等待者先失败，避免 start() 悬挂
    this._rejectHelloWaiter(proc, new Error(`browser-probe 退出 code=${code}`))
    // 只回执属于该进程的请求，绝不碰新进程的 pending
    for (const [id, entry] of this._pending) {
      if (entry.proc !== proc) continue
      clearTimeout(entry.timer)
      this._pending.delete(id)
      entry.resolve({ ok: false, reason: 'probe-exited', hwnd: entry.hwnd, ms: Date.now() - entry.t0, ts: Date.now() })
    }
    // 旧进程迟到的 exit：到此为止，不得清空新进程引用或再排重启
    if (proc !== this._proc) return

    this._proc = null
    this._hello = null
    if (this._stopping) return
    this._stats.lastError = `exited code=${code} signal=${signal}`
    this.emit('exit', { code, signal })
    // 已有启动流程在处理，或本次握手已判定失败：不重复 restart
    if (this._starting || proc.__bpNoRestart) return

    // 指数退避重启：连续失败时逐步拉长间隔，避免打转
    const delays = this.opts.restartDelaysMs
    const delay = delays[Math.min(this._restartAttempt, delays.length - 1)]
    this._restartAttempt += 1
    this._stats.restarts += 1
    if (this._restartTimer) clearTimeout(this._restartTimer)
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null
      this.start().catch((e) => {
        this._stats.lastError = e && e.message
        this.logger.warn?.('[browser-probe] 重启失败:', e && e.message)
      })
    }, delay)
    if (this._restartTimer.unref) this._restartTimer.unref()
  }

  /** 等待指定进程握手；超时或退出即失败 */
  _waitHello(proc) {
    return new Promise((resolve, reject) => {
      if (this._hello && this._proc === proc) {
        resolve(this._hello)
        return
      }
      const timer = setTimeout(() => {
        const waiter = this._helloWaiters.get(proc)
        if (waiter) this._helloWaiters.delete(proc)
        this._stats.lastError = 'handshake-timeout'
        // 先标记再杀：即使 exit 迟到，也不得再排自动重启
        proc.__bpNoRestart = true
        this._safeKill(proc)
        reject(new Error('browser-probe 握手超时'))
      }, this.opts.handshakeTimeoutMs)
      this._helloWaiters.set(proc, {
        resolve: (hello) => {
          clearTimeout(timer)
          resolve(hello)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        }
      })
    })
  }

  _rejectHelloWaiter(proc, err) {
    const waiter = this._helloWaiters.get(proc)
    if (!waiter) return
    this._helloWaiters.delete(proc)
    waiter.reject(err)
  }

  /** 进程是否已经退出：统一收敛 __bpGone / exitCode / signalCode 三种信号 */
  _isGone(proc) {
    if (!proc) return true
    if (proc.__bpGone) return true
    if (proc.exitCode !== null && proc.exitCode !== undefined) return true
    return proc.signalCode != null
  }

  /** 等待进程真正退出（提前退出时清理定时器与监听）；返回是否在超时前退出 */
  _waitProcExit(proc, timeoutMs) {
    if (this._isGone(proc)) return Promise.resolve(true)
    return new Promise((resolve) => {
      let timer = null
      const onExit = () => done(true)
      const done = (ok) => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        proc.removeListener('exit', onExit)
        resolve(ok)
      }
      proc.once('exit', onExit)
      timer = setTimeout(() => done(false), timeoutMs)
      if (timer.unref) timer.unref()
    })
  }

  /** 杀掉指定进程并等待其真正退出；返回是否确认退出 */
  _killAndWait(proc, timeoutMs = this.opts.killWaitMs) {
    if (this._isGone(proc)) return Promise.resolve(true)
    // 先挂监听再 kill：即使退出同步发生也不会漏掉，定时器由 _waitProcExit 负责清理
    const exited = this._waitProcExit(proc, timeoutMs)
    this._safeKill(proc)
    return exited.then((ok) => {
      if (!ok) this.logger.warn?.('[browser-probe] 进程在 %dms 内未退出', timeoutMs)
      return ok
    })
  }

  /** 等待进程退出；返回是否在超时前退出（与 _killAndWait 共用同一判定） */
  _waitExit(proc, timeoutMs) {
    return this._waitProcExit(proc, timeoutMs)
  }

  /** 只对指定进程发 kill 信号，不等退出、不改引用 */
  _safeKill(proc = this._proc) {
    if (!proc) return
    try {
      proc.kill()
    } catch (_) {
      /* ignore */
    }
  }
}

module.exports = { BrowserProbeClient }
