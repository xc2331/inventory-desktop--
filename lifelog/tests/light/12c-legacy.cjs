'use strict'
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const Database=require('better-sqlite3')
const {ensureTables}=require('../../../electron/lifelog-data-store')
const {LifeLogAggregator}=require('../../../electron/lifelog-aggregator')
;(async()=>{
 const source=process.argv[2], dest=process.argv[3]
 if(!source||!dest||fs.existsSync(dest))throw Error('source and fresh destination required')
 const original=new Database(source,{readonly:true,fileMustExist:true})
 try {await original.backup(dest)}finally{original.close()}
 const db=new Database(dest,{fileMustExist:true})
 try{
  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>x.name)
  assert(tables.includes('items'))
  const before=db.prepare('SELECT count(*) n FROM items').get().n
  const sample=db.prepare('SELECT * FROM items LIMIT 1').get()
  ensureTables(db)
  const report=new LifeLogAggregator({getDb:()=>db,logger:{warn(){},error(){}}}).daily(Date.now())
  assert.equal(db.prepare('SELECT count(*) n FROM items').get().n,before)
  if(sample){const row=db.prepare('SELECT * FROM items WHERE id=?').get(sample.id);assert.deepEqual(row,sample)}
  assert.equal(db.pragma('integrity_check',{simple:true}),'ok')
  console.log(JSON.stringify({itemCount:before,itemPreserved:!!sample,identityOk:report.checks.identityOk,integrity:'ok'}))
 }finally{db.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
