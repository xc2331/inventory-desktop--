'use strict'
// Run with ELECTRON_RUN_AS_NODE=1; takes a read-only SQLite snapshot path.
const Database = require('better-sqlite3')
const { LifeLogAggregator } = require('../../electron/lifelog-aggregator')
const { performance } = require('perf_hooks')
const db = new Database(process.argv[2], { readonly: true, fileMustExist: true })
const day = db.prepare("SELECT date(started_at/1000,'unixepoch','localtime') day, count(*) count FROM lifelog_window_events GROUP BY day ORDER BY count DESC, day DESC LIMIT 1").get()
if (!day) throw new Error('No window records')
const [y,m,d] = day.day.split('-').map(Number)
const anchor = new Date(y,m-1,d,12).getTime()
const agg = new LifeLogAggregator({getDb:db})
const result = { day, measurements: {} }
for (const kind of ['daily','weekly','monthly']) {
  if (global.gc) global.gc()
  const before = process.memoryUsage()
  const start = performance.now()
  const report = agg[kind](anchor)
  const ms = performance.now() - start
  const after = process.memoryUsage()
  result.measurements[kind] = { ms, rssBefore:before.rss, rssAfter:after.rss, heapBefore:before.heapUsed, heapAfter:after.heapUsed, warnings:report.warnings }
  if (kind === 'daily') {
    const tasks = report.tasks.slice().sort((a,b)=>b.activeMs-a.activeMs)
    result.daily = { rawWindowRows:day.count, segments:report.totals.segments, activeMs:report.totals.activeMs,
      taskCount:tasks.length, taskMs:tasks.reduce((n,t)=>n+t.activeMs,0), unassignedMs:tasks.filter(t=>t.status==='unassigned').reduce((n,t)=>n+t.activeMs,0),
      crossAppCount:tasks.filter(t=>t.apps.length>1).length, checks:report.checks,
      top:tasks.slice(0,10).map(t=>({theme:t.theme,project:t.project,status:t.status,kind:t.kind,workConfidence:t.workConfidence,windowConfidence:t.windowConfidence,segmentCount:t.segments.length,apps:t.apps,files:t.files,pages:t.pages,operations:t.operations,start:t.start,end:t.end,activeMs:t.activeMs,confidence:t.confidence,evidence:t.evidence})) }
  }
}
console.log(JSON.stringify(result))
db.close()
