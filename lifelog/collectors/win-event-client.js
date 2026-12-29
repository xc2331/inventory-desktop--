'use strict'

// WinEventClient：启动并守护原生辅助进程 native/win-event/bin/win-event.exe
// 通信：stdin/stdout JSONL（一行一个 JSON），stderr 仅诊断日志。
// 职责：握手、心跳、异常退出检测、指数退避自动重启、优雅关闭、消息校验。

const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { EventEmitter } = require('events')

const PROTO_VERSION = 1
const MAX_LINE_BYTES = 64 * 1024
const TS_TOLERANCE_MS = 2 * 60 * 1000

/** 按运行形态解析 exe 路径：开发态 → 仓库内；打包态 → asar 解包目录 */
function resolveExePath() {
  const envPath = process.env.LIFELOG_WIN_EVENT_EXE
  if (envPath && fs.existsSync(envPath)) return envPath
  const candidates = []
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'native', 'win-event', 'bin', 'win-event.exe'))
    candidates.push(path.join(process.resourcesPath, 'native', 'win-event', 'bin', 'win-event.exe'))
  }
  candidates.push(path.join(__dirname, '..', '..', 'native', 'win-event', 'bin', 'win-event.exe'))
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  return null
}

function validateMessage(msg) {
  if (!msg || typeof msg !== 'object') return 'not-object'
  if (typeof msg.type !== 'string') return 'missing-type'
  switch (msg.type) {
    case 'hello':
      if (msg.proto !== PROTO_VERSION) return 'proto-mismatch'
      return null
    case 'event': {
      if (msg.kind !== 'foreground' && msg.kind !== 'title') return 'bad-kind'
      if (!Number.isFinite(msg.hwnd) || msg.hwnd <= 0) return 'bad-hwnd'
      if (!Number.isFinite(msg.pid) || msg.pid <= 0) return 'bad-pid'
      if (!Number.isFinite(msg.ts)) return 'bad-ts'
      if (Math.abs(Date.now() - msg.ts) > TS_TOLERANCE_MS) return 'ts-out-of-range'
      return null
    }
    case 'heartbeat':
    case 'pong':
    case 'bye':
      return null
    default:
      return 'unknown-type'
  }
}

class WinEventClient extends EventEmitter {
  constructor(options = {}) {
    super()
    this.exePath = options.exePath || resolveExePath()
    this.logger = options.logger || console
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 5000
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 12000
    this.pingIntervalMs = options.pingIntervalMs ?? 5000
    this.restartBaseMs = options.restartBaseMs ?? 500
    this.restartMaxMs = options.restartMaxMs ?? 30000
    this.stableResetMs = options.stableResetMs ?? 30000
    this.shutdownGraceMs = options.shutdownGraceMs ?? 1500

    this._child = null
    this._stopping = false
    this._restartAttempt = 0
    this._timers = { handshake: null, watchdog: null, ping: null, restart: null }
    this._readyAt = null
    this._lastMessageAt = null
    this._lastStderr = []
    this._pendingPings = new Map()
    this._seq = 0
    this._state = 'stopped'
    this._stats = {
      restarts: 0,
      messages: 0,
      events: 0,
      invalidMessages: 0,
      handshakeTimeouts: 0,
      heartbeatTimeouts: 0,
      lastError: null,
      lastEventAt: null,
      lastEventKind: null,
      rttMs: null,
      stderrLines: 0
    }
  }

  get state() {
    return this._state
  }

  get running() {
    return this._state === 'ready'
  }

  start() {
    if (this._child || this._stopping) return
    if (!this.exePath) {
      this._stats.lastError = 'win-event.exe 未找到'
      this._state = 'unavailable'
      this.logger.error?.('[lifelog] win-event.exe 未找到，事件通道不可用（轮询通道仍工作）')
      return
    }
    this._state = 'starting'
    const child = spawn(this.exePath, ['--verbose'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this._child = child
    this._lastMessageAt = Date.now()
    this._readyAt = null

    child.on('error', (e) => {
      this._stats.lastError = `spawn: ${e && e.message}`
      this.logger.error?.('[lifelog] win-event 启动失败:', e && e.message)
      this._handleDown('spawn-error')
    })
    child.on('exit', (code, signal) => {
      this._handleDown(`exit:${code ?? signal}`)
    })
    child.stdin.on('error', () => { /* 管道断开由 exit 统一处理 */ })

    readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      if (line.length > MAX_LINE_BYTES) {
        this._stats.invalidMessages += 1
        return
      }
      this._onLine(line)
    })
    readline.createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', (line) => {
      this._stats.stderrLines += 1
      this._lastStderr.push(line)
      if (this._lastStderr.length > 50) this._lastStderr.shift()
      this.emit('diagnostic', line)
    })

    this._timers.handshake = setTimeout(() => {
      if (this._state !== 'ready') {
        this._stats.handshakeTimeouts += 1
        this._stats.lastError = 'handshake-timeout'
        this.logger.warn?.('[lifelog] win-event 握手超时，重启')
        this._handleDown('handshake-timeout')
      }
    }, this.handshakeTimeoutMs)

    this._timers.watchdog = setInterval(() => this._watchdog(), 1000)
    this._timers.ping = setInterval(() => this._sendPing(), this.pingIntervalMs)
  }

  async stop() {
    this._stopping = true
    this._clearTimers()
    const child = this._child
    if (!child) {
      this._state = 'stopped'
      return
    }
    await new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      child.once('exit', finish)
      try {
        child.stdin.write(JSON.stringify({ cmd: 'shutdown' }) + '\n')
      } catch (_) { /* 忽略 */ }
      setTimeout(() => {
        if (!done) {
          try { child.kill() } catch (_) { /* 忽略 */ }
          this._child = null
          this._state = 'stopped'
          finish()
        }
      }, this.shutdownGraceMs)
    })
    this._child = null
    this._state = 'stopped'
  }

  /** 供上层诊断/日志使用 */
  health() {
    const aliveFor = this._readyAt ? Date.now() - this._readyAt : 0
    return {
      ok: this._state === 'ready',
      state: this._state,
      exePath: this.exePath,
      pid: this._child && this._child.pid ? this._child.pid : null,
      restarts: this._stats.restarts,
      events: this._stats.events,
      messages: this._stats.messages,
      invalidMessages: this._stats.invalidMessages,
      handshakeTimeouts: this._stats.handshakeTimeouts,
      heartbeatTimeouts: this._stats.heartbeatTimeouts,
      rttMs: this._stats.rttMs,
      lastEventAt: this._stats.lastEventAt,
      lastEventKind: this._stats.lastEventKind,
      lastError: this._stats.lastError,
      readyForMs: aliveFor,
      lastStderr: this._lastStderr.slice(-5)
    }
  }

  // ---------- 内部 ----------

  _onLine(line) {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch (_) {
      this._stats.invalidMessages += 1
      this.emit('invalid', { reason: 'bad-json', line: trimmed.slice(0, 200) })
      return
    }
    const err = validateMessage(msg)
    if (err) {
      this._stats.invalidMessages += 1
      this.emit('invalid', { reason: err, msg })
      return
    }
    this._stats.messages += 1
    this._lastMessageAt = Date.now()

    switch (msg.type) {
      case 'hello':
        this._state = 'ready'
        this._readyAt = Date.now()
        if (this._timers.handshake) {
          clearTimeout(this._timers.handshake)
          this._timers.handshake = null
        }
        this.emit('ready', { pid: msg.pid, arch: msg.arch })
        break
      case 'event':
        this._stats.events += 1
        this._stats.lastEventAt = msg.ts
        this._stats.lastEventKind = msg.kind
        this.emit('event', {
          kind: msg.kind,
          hwnd: msg.hwnd,
          pid: msg.pid,
          ts: msg.ts,
          seq: msg.n,
          receivedAt: Date.now()
        })
        break
      case 'pong': {
        const sent = this._pendingPings.get(msg.n)
        if (sent) {
          this._stats.rttMs = Date.now() - sent
          this._pendingPings.delete(msg.n)
        }
        break
      }
      case 'bye':
        this.emit('bye', msg.reason)
        break
      case 'heartbeat':
        break
      default:
        break
    }
  }

  _watchdog() {
    if (this._state !== 'ready' || this._stopping) return
    const silence = Date.now() - (this._lastMessageAt || 0)
    if (silence > this.heartbeatTimeoutMs) {
      this._stats.heartbeatTimeouts += 1
      this._stats.lastError = 'heartbeat-timeout'
      this.logger.warn?.('[lifelog] win-event 心跳超时（静默 %dms），重启', silence)
      this._handleDown('heartbeat-timeout')
      return
    }
    if (this._readyAt && Date.now() - this._readyAt > this.stableResetMs && this._restartAttempt > 0) {
      this._restartAttempt = 0
    }
  }

  _sendPing() {
    const child = this._child
    if (!child || this._state !== 'ready' || this._stopping) return
    const n = ++this._seq
    this._pendingPings.set(n, Date.now())
    if (this._pendingPings.size > 32) {
      const oldest = this._pendingPings.keys().next().value
      this._pendingPings.delete(oldest)
    }
    try {
      child.stdin.write(JSON.stringify({ cmd: 'ping', n }) + '\n')
    } catch (_) { /* 忽略，等心跳超时 */ }
  }

  _handleDown(reason) {
    const child = this._child
    this._child = null
    if (child) {
      try { child.kill() } catch (_) { /* 忽略 */ }
    }
    if (this._timers.handshake) {
      clearTimeout(this._timers.handshake)
      this._timers.handshake = null
    }
    this._pendingPings.clear()
    const wasReady = this._state === 'ready'
    if (this._stopping) {
      this._state = 'stopped'
      return
    }
    this._state = 'restarting'
    this._stats.restarts += 1
    this._restartAttempt += 1
    this.emit('down', { reason, wasReady, restarts: this._stats.restarts })

    const delay = Math.min(this.restartBaseMs * Math.pow(2, this._restartAttempt - 1), this.restartMaxMs)
    this.logger.warn?.('[lifelog] win-event 中断（%s），%dms 后第 %d 次重启', reason, delay, this._stats.restarts)
    if (this._timers.restart) clearTimeout(this._timers.restart)
    this._timers.restart = setTimeout(() => {
      this._timers.restart = null
      if (this._stopping) return
      this.emit('restart', { attempt: this._restartAttempt, delay })
      this.start()
    }, delay)
  }

  _clearTimers() {
    for (const k of Object.keys(this._timers)) {
      const t = this._timers[k]
      if (t) clearTimeout(t)
      this._timers[k] = null
    }
  }
}

module.exports = { WinEventClient, resolveExePath, validateMessage, PROTO_VERSION }
