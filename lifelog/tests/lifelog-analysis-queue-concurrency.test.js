'use strict'
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const Database = require('better-sqlite3')
const { AnalysisQueue } = require('../background/analysis-queue')

function child(dbPath) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(__dirname, 'light', 'claim-child.cjs'), dbPath], {
      env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}, windowsHide:true, stdio:['ignore','pipe','pipe']
    })
    let out='', err=''
    p.stdout.on('data', x => { out += x }); p.stderr.on('data', x => { err += x })
    p.on('error', reject)
    p.on('close', code => { if (code !== 0) reject(new Error(err || `child exit ${code}`)); else resolve(JSON.parse(out)) })
  })
}
;(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lifelog-analysis-queue-'))
  let db
  try {
    const dbPath = path.join(temp, 'test.db'); db = new Database(dbPath)
    db.pragma('journal_mode = WAL'); db.pragma('busy_timeout = 5000')
    new AnalysisQueue({getDb:()=>db,now:()=>10000}).enqueue({kind:'visual',dedupeKey:'capture-fixture'})
    const settled = await Promise.allSettled([child(dbPath),child(dbPath)])
    const failed = settled.find(x => x.status === 'rejected')
    if (failed) throw failed.reason
    const results = settled.map(x => x.value)
    assert.equal(results.filter(x=>x.claimed).length, 1)
    assert.equal(db.prepare("SELECT count(*) n FROM lifelog_analysis_jobs WHERE status='running'").get().n, 1)
    console.log('PASS two-process SQLite claim is exclusive')
  } finally { db?.close(); fs.rmSync(temp, {recursive:true,force:true}) }
})().catch(e=>{console.error(e);process.exitCode=1})
