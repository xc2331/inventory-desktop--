'use strict'

// WindowProvider：唯一允许接触 get-windows 的地方。
// 业务代码只依赖本封装，不直接 require/import get-windows。
//
// 已知坑（实测）：
//  1) get-windows@9.3.0 是纯 ESM（"type":"module"），Electron 31 内置 Node 20 不支持
//     require(ESM)，因此必须用动态 import()。相同调用在 Node 24 下 require 是"能跑"，
//     会掩盖这个差异。
//  2) 原生绑定缺失时 get-windows 会静默返回 undefined（不抛错），必须自检。

const fs = require('fs')
const path = require('path')

const BINDING_DIR_HINT = path.join('node_modules', 'get-windows', 'lib', 'binding')

class WindowProvider {
  constructor(options = {}) {
    this.moduleName = options.moduleName || 'get-windows'
    this.logger = options.logger || console
    this._gw = null
    this._initError = null
    this._bindingPath = null
    this._stats = {
      samples: 0,
      failures: 0,
      consecutiveFailures: 0,
      lastError: null,
      lastSuccessAt: null,
      lastDurationMs: null,
      totalDurationMs: 0
    }
  }

  /** 加载 get-windows 并做一次自检；失败不抛出，通过 health() 暴露 */
  async init() {
    if (this._gw) return this.health()
    try {
      const mod = await import(this.moduleName)
      this._gw = mod && mod.default && mod.default.activeWindowSync ? mod.default : mod
      if (typeof this._gw.activeWindowSync !== 'function') {
        throw new Error('get-windows 缺少 activeWindowSync')
      }
      const probe = this._gw.activeWindowSync()
      if (probe === undefined || probe === null) {
        throw new Error('原生绑定未加载（get-windows 返回 undefined），请检查二进制是否随包解压')
      }
      this._bindingPath = this._guessBindingPath()
      this.logger.info?.('[lifelog] WindowProvider 就绪，绑定:', this._bindingPath || 'unknown')
    } catch (e) {
      this._initError = e
      this._gw = null
      this.logger.error?.('[lifelog] WindowProvider 初始化失败:', e && e.message)
    }
    return this.health()
  }

  get ready() {
    return Boolean(this._gw)
  }

  /**
   * 读取当前前台窗口。永不抛出：失败返回 ok:false，窗口字段为 null。
   * @returns {{ok:boolean,window:object|null,error:string|null,durationMs:number,ts:number}}
   */
  sample() {
    const ts = Date.now()
    const start = process.hrtime.bigint()
    if (!this._gw) {
      return { ok: false, window: null, error: this._initError ? String(this._initError.message) : 'not-initialized', durationMs: 0, ts }
    }
    let raw
    try {
      raw = this._gw.activeWindowSync()
    } catch (e) {
      const msg = e && e.message ? e.message : String(e)
      this._recordFailure(msg)
      return { ok: false, window: null, error: msg, durationMs: this._elapsedMs(start), ts }
    }
    const durationMs = this._elapsedMs(start)
    if (raw === undefined || raw === null) {
      const msg = 'activeWindowSync 返回空（原生绑定或窗口不可访问）'
      this._recordFailure(msg)
      return { ok: false, window: null, error: msg, durationMs, ts }
    }
    const window = normalizeWindow(raw)
    this._stats.samples += 1
    this._stats.consecutiveFailures = 0
    this._stats.lastError = null
    this._stats.lastSuccessAt = ts
    this._stats.lastDurationMs = durationMs
    this._stats.totalDurationMs += durationMs
    return { ok: true, window, error: null, durationMs, ts }
  }

  health() {
    const avg = this._stats.samples > 0 ? this._stats.totalDurationMs / this._stats.samples : null
    return {
      ok: Boolean(this._gw) && this._stats.consecutiveFailures < 5,
      ready: Boolean(this._gw),
      initError: this._initError ? String(this._initError.message) : null,
      bindingPath: this._bindingPath,
      samples: this._stats.samples,
      failures: this._stats.failures,
      consecutiveFailures: this._stats.consecutiveFailures,
      lastError: this._stats.lastError,
      lastSuccessAt: this._stats.lastSuccessAt,
      lastDurationMs: this._stats.lastDurationMs,
      avgDurationMs: avg
    }
  }

  _elapsedMs(startNs) {
    return Number(process.hrtime.bigint() - startNs) / 1e6
  }

  _recordFailure(msg) {
    this._stats.failures += 1
    this._stats.consecutiveFailures += 1
    this._stats.lastError = msg
  }

  _guessBindingPath() {
    try {
      let pkgRoot
      try {
        pkgRoot = path.dirname(require.resolve('get-windows/package.json'))
      } catch (_) {
        // get-windows 的 exports 未暴露 package.json，退回用入口文件定位
        pkgRoot = path.dirname(require.resolve('get-windows'))
      }
      const root = path.join(pkgRoot, 'lib', 'binding')
      if (!fs.existsSync(root)) return null
      const dirs = fs.readdirSync(root).filter((d) => d.includes(process.platform) && d.includes(process.arch))
      for (const d of dirs) {
        const files = fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.node'))
        if (files.length) return path.join(root, d, files[0])
      }
      return null
    } catch (_) {
      return null
    }
  }
}

/** 把 get-windows 的窗口对象归一化；缺失字段为 null，不猜测 */
function normalizeWindow(raw) {
  const owner = raw.owner || {}
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : null
  const app = typeof owner.name === 'string' && owner.name.trim() ? owner.name.trim() : null
  const exePath = typeof owner.path === 'string' && owner.path.trim() ? owner.path : null
  const pid = Number.isInteger(owner.processId) && owner.processId > 0 ? owner.processId : null
  const windowId = Number.isInteger(raw.id) && raw.id > 0 ? raw.id : null
  // 应用名缺失时，用 exe 文件名兜底（仍是真实数据，不是猜测）
  const executableName = exePath ? path.win32.basename(exePath).replace(/\.exe$/i, '').trim() : null
  // Electron 应用有时统一上报产品名 Electron；此时可执行文件名能区分不同软件。
  const appName = app && !(/^electron(?:\.exe)?$/i.test(app) && executableName && !/^electron$/i.test(executableName))
    ? app
    : executableName || app
  return { windowId, app: appName, pid, title, exePath, bounds: raw.bounds || null }
}

module.exports = { WindowProvider, normalizeWindow, BINDING_DIR_HINT }
