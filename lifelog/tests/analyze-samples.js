// 解析真实运行的应用日志（main.js 的 [lifelog-sample] 行），给出采样质量报告。
// 用法：node lifelog/tests/analyze-samples.js <app.log> [out.json]
const fs = require('fs')

const file = process.argv[2]
const outFile = process.argv[3]
if (!file || !fs.existsSync(file)) {
  console.log(JSON.stringify({ error: 'log not found', file }))
  process.exit(0)
}

const RE = /^\[lifelog-sample\] (\d+) src=(\S+) changed=(\d) app=(.*?) pid=(\S*) hwnd=(\S*) title=(.*)$/
const rows = []
for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
  const m = RE.exec(raw)
  if (!m) continue
  rows.push({
    ts: Number(m[1]),
    src: m[2],
    changed: m[3] === '1',
    app: m[4],
    pid: m[5],
    hwnd: m[6],
    title: m[7]
  })
}

const bySource = {}
let sameContentAsPrev = 0
let falseChange = 0
let missedChange = 0
let fastDuplicates = 0
const pollGaps = []
const allGaps = []
const apps = new Set()
for (let i = 0; i < rows.length; i++) {
  const r = rows[i]
  bySource[r.src] = (bySource[r.src] || 0) + 1
  apps.add(r.app || '(unknown)')
  const p = rows[i - 1]
  if (!p) continue
  const gap = r.ts - p.ts
  allGaps.push(gap)
  if (r.src === 'poll' && p.src === 'poll') pollGaps.push(gap)
  const same = p.app === r.app && p.hwnd === r.hwnd && p.title === r.title && p.pid === r.pid
  if (same) sameContentAsPrev++
  if (r.changed && same) falseChange++
  if (!r.changed && !same) missedChange++
  if (same && gap < 800) fastDuplicates++
}

function stats(arr) {
  if (!arr.length) return null
  const s = [...arr].sort((a, b) => a - b)
  const pick = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))]
  return { count: s.length, min: s[0], p50: pick(0.5), p95: pick(0.95), max: s[s.length - 1] }
}

const report = {
  file,
  samples: rows.length,
  changes: rows.filter((r) => r.changed).length,
  bySource,
  distinctApps: apps.size,
  apps: [...apps],
  pollIntervalMs: stats(pollGaps),
  sampleGapMs: stats(allGaps),
  pollGapsOver3s: pollGaps.filter((g) => g > 3000).length,
  sameContentAsPrev,
  falseChange,
  missedChange,
  fastDuplicatesUnder800ms: fastDuplicates
}
const text = JSON.stringify(report, null, 2)
console.log(text)
if (outFile) fs.writeFileSync(outFile, text)
