'use strict'

// 07-A 应用上下文识别：独立测试程序。
//
// 用法：
//   node lifelog/tests/app-context-live.js              跑真实样本 + 当前前台窗口
//   node lifelog/tests/app-context-live.js --watch 30   连续采样 30 秒（期间可切换窗口）
//
// 只读：复用现有 WindowProvider（get-windows），不启动 Electron、不读写数据库、
// 不启动 browser-probe、不修改 UI。

const { WindowProvider } = require('../collectors/window-provider')
const { explainContext } = require('../context')
const fixture = require('./fixtures/app-context-windows.json')

const WATCH_SECONDS = (() => {
  const i = process.argv.indexOf('--watch')
  if (i === -1) return 0
  const n = Number(process.argv[i + 1])
  return Number.isFinite(n) && n > 0 ? n : 20
})()

function short(v, max = 48) {
  if (v === null || v === undefined) return 'null'
  const s = String(v)
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function printResult(tag, source, result) {
  const { context: c, evidence: e } = result
  console.log(`${tag} ${short(source, 60)}`)
  console.log(
    `     app=${c.app} category=${c.category} documentName=${short(c.documentName)} ` +
      `projectName=${short(c.projectName)} confidence=${c.confidence} matchedBy=${e.matchedBy || 'null'}`
  )
  if (c.filePath || c.projectPath) {
    console.log(`     filePath=${short(c.filePath, 80)} projectPath=${short(c.projectPath, 80)}`)
  }
}

function isRecognized(c) {
  return c.category !== null && c.confidence !== 'unknown'
}

async function runFixture() {
  console.log('=== 1. 真实窗口样本（本机采集，标题原样） ===')
  console.log(`采集时间：${fixture.capturedAt}`)
  console.log(`采集机器：${fixture.host}`)
  console.log('')
  let ok = 0
  let unknown = 0
  for (const w of fixture.windows) {
    const result = explainContext({ app: w.owner, exePath: w.exe, windowTitle: w.title })
    if (isRecognized(result.context)) {
      ok += 1
      printResult('[识别]', `${w.owner} | ${w.title}`, result)
    } else {
      unknown += 1
      printResult('[未识别]', `${w.owner} | ${w.title}`, result)
    }
  }
  console.log('')
  console.log(`样本汇总：识别 ${ok}，未识别 ${unknown}，共 ${fixture.windows.length}`)
  console.log('')
  return { ok, unknown }
}

function printLive(result) {
  const { context: c, evidence: e } = result
  console.log(
    `前台窗口 app=${c.app} category=${c.category} documentName=${short(c.documentName)} ` +
      `projectName=${short(c.projectName)} confidence=${c.confidence} matchedBy=${e.matchedBy || 'null'}`
  )
  console.log(`  原始：${e.app || 'null'} | ${short(e.windowTitle, 90)}`)
  console.log(`  exe：${short(e.exePath, 100)}`)
  if (c.filePath || c.projectPath) {
    console.log(`  filePath=${short(c.filePath, 100)} projectPath=${short(c.projectPath, 100)}`)
  }
}

async function main() {
  await runFixture()

  const provider = new WindowProvider()
  await provider.init()
  const health = provider.health()
  console.log('=== 2. 当前前台窗口 ===')
  console.log(`WindowProvider ready=${health.ready} binding=${short(health.bindingPath, 90)}`)
  if (!health.ready) {
    console.error(`无法读取前台窗口：${health.initError || 'unknown'}`)
    process.exitCode = 1
    return
  }

  if (!WATCH_SECONDS) {
    const sample = provider.sample()
    if (!sample.ok) {
      console.error(`采样失败：${sample.error}`)
      process.exitCode = 1
      return
    }
    printLive(
      explainContext({
        app: sample.window.app,
        exePath: sample.window.exePath,
        windowTitle: sample.window.title
      })
    )
    console.log('')
    console.log('（--watch 30 可连续采样，期间切换窗口即可看到识别结果）')
    return
  }

  console.log(`连续采样 ${WATCH_SECONDS} 秒，只在窗口变化时输出……`)
  const endAt = Date.now() + WATCH_SECONDS * 1000
  let lastKey = null
  while (Date.now() < endAt) {
    const sample = provider.sample()
    if (sample.ok) {
      const key = `${sample.window.windowId}|${sample.window.app}|${sample.window.title}`
      if (key !== lastKey) {
        lastKey = key
        printLive(
          explainContext({
            app: sample.window.app,
            exePath: sample.window.exePath,
            windowTitle: sample.window.title
          })
        )
        console.log('')
      }
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  console.log('采样结束。')
}

main().catch((e) => {
  console.error('测试程序异常：', e && e.stack ? e.stack : e)
  process.exitCode = 1
})
