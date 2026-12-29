// 异常恢复 + 资源占用测试：
//  1) 采样期间强杀 win-event.exe，验证握手/心跳检测、指数退避自动重启、轮询兜底不中断
//  2) 重复强杀，确认重启计数与恢复时间
//  3) 优雅停止后确认辅助进程已退出、无残留
// 运行：$env:ELECTRON_RUN_AS_NODE=1; .\node_modules\electron\dist\electron.exe lifelog\tests\restart-test.js
const { execSync } = require('child_process')
const util = require('util')
const { LifeLog } = require('../index')

const t0 = Date.now()
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(2)}s]`, util.format(...a))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const timeline = []
const lifelog = new LifeLog({ logger: { info: () => {}, warn: (m, ...a) => log('WARN', m, ...a), error: (m, ...a) => log('ERR', m, ...a) } })

let sampleCount = 0
lifelog.on('sample', (s, meta) => {
  sampleCount += 1
  timeline.push({ t: Date.now() - t0, app: s.app, source: s.source, changed: meta.changed })
})
lifelog.on('channel', (info) => log('channel', JSON.stringify(info)))

function childPid() {
  const h = lifelog.health().collector.watcher
  return h ? h.pid : null
}

function procStats(pid) {
  try {
    const out = execSync(`powershell -NoProfile -Command "$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($p){'{0}|{1}|{2}' -f [math]::Round($p.CPU,2),[math]::Round($p.WorkingSet64/1MB,1),[math]::Round($p.PrivateMemorySize64/1MB,1)}"`, { encoding: 'utf8' }).trim()
    if (!out) return null
    const [cpu, ws, priv] = out.split('|')
    return { cpuSec: Number(cpu), workingSetMB: Number(ws), privateMB: Number(priv) }
  } catch (_) {
    return null
  }
}

function hardKill(pid) {
  try {
    process.kill(pid, 'SIGKILL')
    return true
  } catch (e) {
    try {
      const r = execSync(`taskkill /F /PID ${pid}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      return true
    } catch (e2) {
      log('强杀失败:', e2 && e2.message, e2 && e2.stderr)
      return false
    }
  }
}

async function main() {
  await lifelog.start()
  await sleep(1500)
  const h0 = lifelog.health().collector.watcher
  log('启动后 watcher:', h0.state, 'pid=', h0.pid, 'exePath=', h0.exePath)
  const pid1 = childPid()

  // 第一轮强杀
  const before1 = sampleCount
  log('强杀 win-event.exe pid=%s', pid1)
  hardKill(pid1)
  const killAt1 = Date.now()
  let recoveredAt1 = null
  for (let i = 0; i < 80; i++) {
    await sleep(100)
    const w = lifelog.health().collector.watcher
    if (w.state === 'ready' && w.pid && w.pid !== pid1) { recoveredAt1 = Date.now(); break }
  }
  log('恢复耗时 %dms，sample 丢失区间新增 %d 条（轮询兜底）', recoveredAt1 ? recoveredAt1 - killAt1 : -1, sampleCount - before1)
  await sleep(2000)

  // 第二轮强杀（验证再次重启仍然有效）
  const pid2 = childPid()
  log('再次强杀 pid=%s', pid2)
  hardKill(pid2)
  const killAt2 = Date.now()
  let recoveredAt2 = null
  for (let i = 0; i < 80; i++) {
    await sleep(100)
    const w = lifelog.health().collector.watcher
    if (w.state === 'ready' && w.pid && w.pid !== pid2) { recoveredAt2 = Date.now(); break }
  }
  log('二次恢复耗时 %dms', recoveredAt2 ? recoveredAt2 - killAt2 : -1)
  await sleep(1500)

  // 资源占用
  const pid3 = childPid()
  const exeStats1 = procStats(pid3)
  const cpu0 = process.cpuUsage()
  const mem0 = process.memoryUsage()
  await sleep(10000)
  const exeStats2 = procStats(pid3)
  const cpu1 = process.cpuUsage(cpu0)
  const mem1 = process.memoryUsage()
  const wallMs = 10000
  const exeCpuDelta = exeStats1 && exeStats2 ? (exeStats2.cpuSec - exeStats1.cpuSec) : null
  const hostCpuPct = ((cpu1.user + cpu1.system) / 1000 / wallMs) * 100
  log('资源占用（10s 窗口）:')
  log('  win-event.exe: CPU 增量 %ss（约 %s%% 单核） 工作集 %sMB 私有 %sMB', exeCpuDelta ?? 'n/a', exeCpuDelta != null ? ((exeCpuDelta / (wallMs / 1000)) * 100).toFixed(2) : 'n/a', exeStats2?.workingSetMB ?? 'n/a', exeStats2?.privateMB ?? 'n/a')
  log('  采集宿主(本进程): CPU %s%% RSS %sMB', hostCpuPct.toFixed(2), (mem1.rss / 1048576).toFixed(1))

  const hEnd = lifelog.health()
  const watcher = hEnd.collector.watcher
  log('累计: samples=%d restarts=%d events=%d invalid=%d handshakeTimeout=%d heartbeatTimeout=%d rtt=%sms',
    hEnd.collector.samples, watcher.restarts, watcher.events, watcher.invalidMessages, watcher.handshakeTimeouts, watcher.heartbeatTimeouts, watcher.rttMs)

  // 优雅关闭
  const pidFinal = childPid()
  await lifelog.stop()
  await sleep(600)
  let stillRunning = false
  try {
    const out = execSync(`powershell -NoProfile -Command "if(Get-Process -Id ${pidFinal} -ErrorAction SilentlyContinue){'yes'}else{'no'}"`, { encoding: 'utf8' }).trim()
    stillRunning = out === 'yes'
  } catch (_) { /* ignore */ }
  log('优雅停止后辅助进程仍存活: %s', stillRunning)

  const duringDowntime = timeline.filter((x) => x.t >= (killAt1 - t0) && x.t <= (killAt1 - t0) + 3000).length
  console.log('\n===== 恢复测试结论 =====')
  console.log(JSON.stringify({
    kill1: { recoveredInMs: recoveredAt1 ? recoveredAt1 - killAt1 : null, samplesDuringDowntime: duringDowntime },
    kill2: { recoveredInMs: recoveredAt2 ? recoveredAt2 - killAt2 : null },
    restarts: watcher.restarts,
    totalSamples: hEnd.collector.samples,
    failures: hEnd.collector.failures,
    exeCpuPercent: exeCpuDelta != null ? Number(((exeCpuDelta / (wallMs / 1000)) * 100).toFixed(2)) : null,
    exeWorkingSetMB: exeStats2?.workingSetMB ?? null,
    hostCpuPercent: Number(hostCpuPct.toFixed(2)),
    hostRssMB: Number((mem1.rss / 1048576).toFixed(1)),
    leftoverProcess: stillRunning
  }, null, 2))
  process.exit(0)
}

main().catch((e) => { console.error('测试失败', e); process.exit(1) })
