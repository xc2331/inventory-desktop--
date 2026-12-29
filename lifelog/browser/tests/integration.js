'use strict'

// 任务05 集成测试：真实链路 JS 编排层 -> browser-probe.exe -> Edge 窗口
//
// 由 integration.ps1 调用（它负责启动一个专用 Edge 实例并注入真实窗口信息）：
//   LL_HWND / LL_PID / LL_TITLE / LL_EXE
//
// 输出：stdout 每行一个 JSON，便于脚本解析；退出码非 0 表示失败。

const path = require('path')
const { BrowserProbeClient } = require('../browser-probe-client')
const { BrowserUrlCollector } = require('../url-collector')

const HWND = Number(process.env.LL_HWND)
const PID = Number(process.env.LL_PID)
const TITLE = process.env.LL_TITLE || ''
const EXE = process.env.LL_EXE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'

let failed = 0
function emit(step, ok, extra = {}) {
  if (!ok) failed += 1
  process.stdout.write(JSON.stringify({ step, ok, ...extra }) + '\n')
}

function waitFor(fn, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const tick = () => {
      const v = fn()
      if (v) return resolve(v)
      if (Date.now() - t0 > timeoutMs) return resolve(null)
      setTimeout(tick, 100)
    }
    tick()
  })
}

function mkSample(over = {}) {
  return {
    timestamp: Date.now(),
    app: 'Microsoft Edge',
    pid: PID,
    windowId: HWND,
    title: TITLE,
    url: null,
    filePath: null,
    projectPath: null,
    idleSeconds: null,
    state: 'active',
    source: 'event',
    quality: 'high',
    ...over
  }
}

;(async () => {
  const client = new BrowserProbeClient({ exePath: path.join(__dirname, '..', '..', '..', 'native', 'browser-probe', 'bin', 'browser-probe.exe') })
  const collector = new BrowserUrlCollector({ client, keepQuery: false })
  const source = {
    handler: null,
    onSample(h) {
      this.handler = h
      return () => {
        this.handler = null
      }
    }
  }
  collector.attach(source)

  const records = []
  collector.on('record', (r) => records.push(r))

  const t0 = Date.now()
  await collector.start()
  const hello = client.hello
  emit('hello', Boolean(hello && hello.proto === 1), {
    il: hello && hello.il,
    listen: hello && hello.listen,
    uia: hello && hello.uia,
    pid: hello && hello.pid
  })
  emit('integrity-medium', hello && hello.il === 'medium', { il: hello && hello.il })

  // 1) 真实窗口：取到 URL
  const tProbe = Date.now()
  const rec = await source.handler(mkSample(), { changed: true, exePath: EXE })
  const probeMs = Date.now() - tProbe
  emit('real-window-url', Boolean(rec && rec.url), {
    url: rec && rec.url,
    domain: rec && rec.domain,
    browser: rec && rec.browser,
    source: rec && rec.source,
    title: rec && rec.title,
    quality: rec && rec.quality,
    probeMs,
    nativeMs: rec && rec.probe && rec.probe.ms,
    via: rec && rec.probe && rec.probe.via,
    tries: rec && rec.probe && rec.probe.tries
  })
  emit('query-stripped', Boolean(rec && rec.url && !rec.url.includes('?') && !rec.url.includes('#')), { url: rec && rec.url })

  // 2) 3 秒补查：URL 未变不产生新记录
  const before = records.length
  const tWait0 = Date.now()
  await new Promise((r) => setTimeout(r, 4000))
  emit('recheck-no-dup', records.length === before, {
    waitedMs: Date.now() - tWait0,
    recordsBefore: before,
    recordsAfter: records.length,
    rechecks: collector.health().rechecks
  })

  // 3) 去重：同一窗口同一标题立刻再来一次不重复探测
  const probesBefore = client.health().probes
  await source.handler(mkSample(), { changed: false, exePath: EXE })
  emit('dedupe', client.health().probes === probesBefore, {
    probesBefore,
    probesAfter: client.health().probes
  })

  // 4) 探测失败降级：无效 HWND -> url=null 且保留标题
  const badRec = await source.handler(mkSample({ windowId: 1, title: 'Fake - 个人 - Microsoft Edge' }), { changed: true, exePath: EXE })
  emit('fail-graceful', Boolean(badRec && badRec.url === null && badRec.source === 'window-only' && badRec.title === 'Fake'), {
    url: badRec && badRec.url,
    source: badRec && badRec.source,
    reason: badRec && badRec.reason,
    title: badRec && badRec.title
  })

  // 5) 恢复：失败后再探测真实窗口仍能取到 URL（标题加空格以绕过去重窗口）
  const rec2 = await source.handler(mkSample({ title: TITLE + ' ' }), { changed: true, exePath: EXE })
  emit('recover-after-failure', Boolean(rec2 && rec2.url), { url: rec2 && rec2.url, source: rec2 && rec2.source })

  const health = collector.health()
  emit('health', true, {
    totalMs: Date.now() - t0,
    probes: health.probes,
    probesOk: health.ok,
    failed: health.failed,
    records: health.records,
    clientP50: health.client.p50Ms,
    clientP95: health.client.p95Ms,
    clientMax: health.client.maxMs,
    restarts: health.client.restarts
  })

  await collector.stop()
  await waitFor(() => !client.running, 2000)
  emit('shutdown', !client.running, {})
  emit('summary', failed === 0, { failed })
  process.exit(failed === 0 ? 0 : 1)
})().catch((e) => {
  emit('fatal', false, { error: String(e && e.message) })
  process.exit(1)
})
