'use strict'
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path')
const {execFileSync}=require('child_process'),Database=require('better-sqlite3')
const exe=process.argv[2];if(!exe)throw Error('compiled write queue test executable required')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lifelog-native-write-queue-'));let db
try{
  const file=path.join(dir,'fixture.db');const out=execFileSync(path.resolve(exe),[file],{encoding:'utf8',windowsHide:true});assert(out.includes('PASS native bounded ordered write queue'))
  db=new Database(file,{readonly:true});assert.equal(db.prepare('SELECT count(*) n FROM lifelog_state_events').get().n,1);assert.equal(db.prepare('SELECT count(*) n FROM lifelog_window_events').get().n,1)
  console.log('PASS native ordered queue retries without duplicate SQLite records')
}finally{db?.close();fs.rmSync(dir,{recursive:true,force:true})}
