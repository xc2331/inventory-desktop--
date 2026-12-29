// 真实采集测试：启动双通道窗口采集，把每个 ActivitySample 写成 JSONL，结束时输出统计。
// 运行：$env:ELECTRON_RUN_AS_NODE=1; .\node_modules\electron\dist\electron.exe lifelog\tests\capture-test.js 30
//   或：node lifelog/tests/capture-test.js 30
const fs = require('fs')
const path = require('path')
const { LifeLog } = require('../index')

const durationSec = Number(process.argv[2] || 30)
const outDir = path.join(__dirname, 'logs')
fs.mkdirSync(outDir, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outFile = path.join(outDir, `capture-${stamp}.jsonl`)
const summaryFile = path.join(outDir, `summary-${stamp}.json`)

const stream = fs.createWriteStream(outFile, { flags: 'a' })
const startedAt = Date.now()
const stats = {
  samples: 0,
  changes: 0,
  errors: 0,
  bySource: {},
  changesBySource: {},
  byApp: {},
  latencies: [],
  eventLatencies: [],
  unknownTitle: 0
}

const lifelog = new LifeLog({ logger: { info: () => {}, warn: (m, ...a) => console.log('[warn]', m, ...a), error: (m, ...a) => console.log('[error]', m, ...a) } })

lifelog.on('sample', (s, meta) => {
  stats.samples += 1
  stats.bySource[s.source] = (stats.bySource[s.source] || 0) + 1
  if (meta.changed) {
    stats.changes += 1
    stats.changesBySource[s.source] = (stats.changesBySource[s.source] || 0) + 1
  }
  const key = `${s.app || '(unknown)'}`
  stats.byApp[key] = (stats.byApp[key] || 0) + 1
  if (!s.title) stats.unknownTitle += 1
  stats.latencies.push(meta.latencyMs)
  stream.write(JSON.stringify({
    t: new Date(s.timestamp).toISOString(),
    rel: s.timestamp - startedAt,
    source: s.source,
    changed: meta.changed,
    app: s.app,
    pid: s.pid,
    windowId: s.windowId,
    title: s.title,
    quality: s.quality,
    state: s.state,
    latencyMs: Number(meta.latencyMs.toFixed(3)),
    exePath: meta.exePath
  }) + '\n')
})

lifelog.on('sample-error', (e) => {
  stats.errors += 1
  stream.write(JSON.stringify({ t: new Date().toISOString(), error: e }) + '\n')
})
lifelog.on('channel', (info) => {
  stream.write(JSON.stringify({ t: new Date().toISOString(), channel: info }) + '\n')
  console.log('[channel]', JSON.stringify(info))
})
lifelog.on('native-event', (e) => {
  stats.eventLatencies.push(Date.now() - e.ts)
})

function pct(arr, p) {
  if (!arr.length) return null
  const s = [...arr].sort((a, b) => a - b)
  return Number(s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(3))
}

async function main() {
  const health0 = await lifelog.start()
  console.log(`启动完成，采集 ${durationSec}s → ${outFile}`)
  console.log('provider:', JSON.stringify(health0.collector.provider))
  console.log('watcher:', JSON.stringify(health0.collector.watcher))
  await new Promise((r) => setTimeout(r, durationSec * 1000))
  const health1 = lifelog.health()
  await lifelog.stop()
  stream.end()

  const summary = {
    startedAt: new Date(startedAt).toISOString(),
    durationSec,
    logFile: outFile,
    stats: {
      ...stats,
      latencies: undefined,
      eventLatencies: undefined,
      latencyMs: { p50: pct(stats.latencies, 0.5), p95: pct(stats.latencies, 0.95), max: pct(stats.latencies, 1) },
      eventLatencyMs: { p50: pct(stats.eventLatencies, 0.5), p95: pct(stats.eventLatencies, 0.95), max: pct(stats.eventLatencies, 1) }
    },
    health: health1
  }
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2))
  console.log('\n===== 采集统计 =====')
  console.log(JSON.stringify(summary.stats, null, 2))
  console.log('===== 健康状态 =====')
  console.log(JSON.stringify(health1, null, 2))
  console.log('\n日志：', outFile, '\n汇总：', summaryFile)
  process.exit(0)
}

main().catch((e) => { console.error('测试失败', e); process.exit(1) })
