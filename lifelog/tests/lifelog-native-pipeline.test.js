'use strict'
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path')
const {execFileSync}=require('child_process'),Database=require('better-sqlite3')
const {LifeLogAggregator}=require('../../electron/lifelog-aggregator')
const exe=process.argv[2];if(!exe)throw Error('compiled pipeline test executable required')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lifelog-native-pipeline-'));let db
try{
  const file=path.join(dir,'fixture.db');const out=execFileSync(path.resolve(exe),[file],{encoding:'utf8',windowsHide:true});assert(out.includes('PASS native window timeline'))
  db=new Database(file,{readonly:true});const rows=db.prepare('SELECT * FROM lifelog_window_events ORDER BY started_at').all()
  assert.equal(rows.length,3);assert.equal(rows[0].duration_ms,2000);assert.equal(rows[1].duration_ms,0);assert.equal(rows[2].duration_ms,1000)
  const report=new LifeLogAggregator({getDb:()=>db,logger:{warn(){},error(){}}}).daily(1700000000000)
  assert.equal(report.totals.activeMs,2000);assert.equal(report.totals.idleMs,3000);assert.equal(report.checks.identityOk,true)
  console.log('PASS native timeline to SQLite to existing daily aggregation')
}finally{db?.close();fs.rmSync(dir,{recursive:true,force:true})}
