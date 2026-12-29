'use strict'
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path')
const {execFileSync}=require('child_process')
const Database=require('better-sqlite3')
const exe=process.argv[2];if(!exe)throw Error('compiled recovery test executable required')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lifelog-native-recovery-'));let db
try {
  const file=path.join(dir,'fixture.db'),run=mode=>execFileSync(path.resolve(exe),[mode,file],{encoding:'utf8',windowsHide:true})
  run('crash');assert(run('recover').includes('PASS native abandoned session recovery'))
  db=new Database(file,{readonly:true})
  const old=db.prepare("SELECT * FROM lifelog_sessions WHERE session_id='abandoned-fixture'").get()
  assert.equal(old.exit_type,'unclean-exit');assert.equal(old.ended_at,1700000002000)
  const w=db.prepare("SELECT * FROM lifelog_window_events WHERE client_id='crash-window'").get()
  assert.equal(w.ended_at,1700000002000);assert.equal(w.duration_ms,2000);assert.equal(w.end_reason,'unclean-exit')
  assert.equal(db.pragma('integrity_check',{simple:true}),'ok')
  console.log('PASS abandoned native session recovered at last observation')
} finally {db?.close();fs.rmSync(dir,{recursive:true,force:true})}
