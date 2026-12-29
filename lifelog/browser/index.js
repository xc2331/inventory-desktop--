'use strict'

// 浏览器 URL 采集模块入口（任务05）。
//
// 使用方式（Electron 主进程 / 独立脚本）：
//   const { startBrowserUrlCollector } = require('./lifelog/browser')
//   const b = startBrowserUrlCollector({ lifelog })       // 传入 lifelog 单例即自动订阅窗口样本
//   b.on('record', (rec) => { ... })                       // 每条浏览记录
//   app.on('will-quit', () => stopBrowserUrlCollector())
//
// 说明：
//  - 不修改已验收的窗口采集模块；只通过 lifelog.onSample() 订阅消费。
//  - 原生辅助进程 browser-probe.exe 独立运行，不引入 PowerShell 常驻采集器。
//  - 取不到 URL 时 url=null（不猜测）；隐私窗口不记录 URL。

const fs = require('fs')
const path = require('path')
const { BrowserProbeClient } = require('./browser-probe-client')
const { BrowserUrlCollector } = require('./url-collector')
const urlParse = require('./url-parse')

let _instance = null

/**
 * 解析 browser-probe.exe 路径：开发态 → 仓库内；打包态 → asar 解包目录。
 * 与 win-event 的解析方式保持一致，另支持环境变量覆盖（测试/排障用）。
 */
function resolveExePath() {
  const envPath = process.env.LIFELOG_BROWSER_PROBE_EXE
  if (envPath && fs.existsSync(envPath)) return envPath
  const candidates = []
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'native', 'browser-probe', 'bin', 'browser-probe.exe'))
    candidates.push(path.join(process.resourcesPath, 'native', 'browser-probe', 'bin', 'browser-probe.exe'))
  }
  candidates.push(path.join(__dirname, '..', '..', 'native', 'browser-probe', 'bin', 'browser-probe.exe'))
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  return null // 交给客户端默认路径，由客户端报错并降级，不在这里抛异常
}

/**
 * 启动浏览器 URL 采集（单例）。
 * @param {object} options { lifelog, exePath, logger, recheckMs, keepQuery, client }
 * @returns {BrowserUrlCollector}
 */
function startBrowserUrlCollector(options = {}) {
  if (_instance) return _instance
  const logger = options.logger || console
  const exePath = options.exePath || resolveExePath() || undefined
  const client = options.client || new BrowserProbeClient({ exePath, logger })
  const collector = new BrowserUrlCollector({ ...options, exePath, client, logger })
  if (options.lifelog) collector.attach(options.lifelog)
  _instance = collector
  collector.start().catch((e) => {
    logger.error?.('[browser-url] 启动失败:', e && e.message)
  })
  return collector
}

function getBrowserUrlCollector() {
  return _instance
}

async function stopBrowserUrlCollector() {
  if (!_instance) return
  const inst = _instance
  _instance = null
  await inst.stop()
}

module.exports = {
  startBrowserUrlCollector,
  getBrowserUrlCollector,
  stopBrowserUrlCollector,
  resolveExePath,
  BrowserUrlCollector,
  BrowserProbeClient,
  urlParse
}
