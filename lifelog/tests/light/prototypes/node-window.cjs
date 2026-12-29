'use strict'
// Isolated comparison prototype: never persists windows outside the fixture.
const fs = require('fs')
const { WinEventClient } = require('../../../collectors/win-event-client')
const [rawPid, output, rawSeconds] = process.argv.slice(2)
const fixturePid = Number(rawPid), seconds = Number(rawSeconds)
if (!Number.isInteger(fixturePid) || fixturePid <= 0 || !output || !Number.isFinite(seconds) || seconds <= 0 || seconds > 600) {
  console.error('usage: node-window PID OUTPUT SECONDS')
  process.exit(2)
}
let pending = false, count = 0, activeWindow
const watcher = new WinEventClient({ logger: { info() {}, warn() {}, error() {}, debug() {} } })
async function record(kind) {
  if (pending) return
  pending = true
  try {
    const w = await activeWindow()
    if (w?.owner?.processId !== fixturePid || !String(w.title || '').startsWith('LifeLog 12A Fixture')) return
    fs.appendFileSync(output, JSON.stringify({ type: kind, ts: Date.now(), pid: fixturePid, hwnd: w.id, title: w.title }) + '\n')
    count++
  } finally { pending = false }
}
;(async () => {
  activeWindow = (await import('get-windows')).activeWindow
  watcher.on('event', e => { if (e.pid === fixturePid) record(e.kind).catch(() => {}) })
  watcher.start()
  if (watcher._child?.pid) console.error(`helperPid=${watcher._child.pid}`)
  await record('initial')
  setTimeout(async () => { await watcher.stop(); console.error(`fixture events=${count}`) }, seconds * 1000)
})().catch(e => { console.error(e.message); process.exitCode = 1 })
