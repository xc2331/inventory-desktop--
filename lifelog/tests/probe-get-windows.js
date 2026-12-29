// 开发期探针：验证 get-windows 在 Electron 31（Node 20.18）主进程中的加载与字段/耗时
// get-windows@9.3.0 是纯 ESM（"type":"module"），Node 20 不支持 require(ESM)，必须动态 import()
// 运行：$env:ELECTRON_RUN_AS_NODE=1; .\node_modules\electron\dist\electron.exe lifelog/tests/probe-get-windows.js
// 或在带窗口的 Electron 主进程中 require 本文件后调用 probe()
function log(...a) { process.stdout.write(a.join(' ') + '\n') }

async function probe() {
  log('node', process.versions.node, 'electron', process.versions.electron, 'napi', process.versions.napi, 'arch', process.arch)
  let gw
  try {
    const mod = await import('get-windows')
    gw = mod.default || mod
    log('import ok keys=', Object.keys(gw).join(','))
  } catch (e) {
    log('IMPORT FAILED:', e && e.message)
    return { ok: false, error: String(e && e.message) }
  }
  const out = { ok: true, samples: [] }
  try {
    const t = process.hrtime.bigint()
    const w = gw.activeWindowSync()
    out.firstMs = Number(process.hrtime.bigint() - t) / 1e6
    out.first = w
    log('sync ms=', out.firstMs.toFixed(2), JSON.stringify(w))
  } catch (e) {
    log('SYNC FAILED:', e && e.message)
    out.ok = false
    out.error = String(e && e.message)
  }
  const times = []
  for (let i = 0; i < 30; i++) {
    const t = process.hrtime.bigint()
    try { gw.activeWindowSync() } catch (_) { out.fail = (out.fail || 0) + 1 }
    times.push(Number(process.hrtime.bigint() - t) / 1e6)
  }
  const sorted = [...times].sort((a, b) => a - b)
  out.timing = { min: sorted[0], median: sorted[15], max: sorted[29], samples: times }
  log('30x activeWindowSync ms: min', sorted[0].toFixed(2), 'median', sorted[15].toFixed(2), 'max', sorted[29].toFixed(2), 'fail', out.fail || 0)
  return out
}

module.exports = { probe }

if (require.main === module) {
  probe().then(() => process.exit(0), (e) => { log('FATAL', e && e.stack); process.exit(1) })
}
