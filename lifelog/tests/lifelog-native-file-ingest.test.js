'use strict'
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path')
const {spawn}=require('child_process')
const Database=require('better-sqlite3')
const exe=process.argv[2];if(!exe)throw Error('compiled file ingest test executable required')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
;(async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lifelog-native-ingest-')),root=path.join(dir,'watch'),dbPath=path.join(dir,'test.db');fs.mkdirSync(root)
  const child=spawn(path.resolve(exe),[root,dbPath],{windowsHide:true,stdio:['pipe','pipe','pipe']});let out='',err='',db
  child.stdout.on('data',x=>{out+=x});child.stderr.on('data',x=>{err+=x})
  try{
    const until=Date.now()+5000;while(!/(?:^|\n)ready\r?\n/.test(out)&&Date.now()<until)await wait(20)
    assert(/(?:^|\n)ready\r?\n/.test(out),`ingest not ready: ${err}`)
    const a=path.join(root,'fixture.txt'),b=path.join(root,'renamed.txt')
    fs.writeFileSync(a,'fixture');await wait(300);fs.appendFileSync(a,' change');await wait(300);fs.renameSync(a,b);await wait(300);fs.unlinkSync(b);await wait(500)
    const exit=new Promise(resolve=>child.once('close',resolve));child.stdin.end('stop\n');assert.equal(await exit,0,err)
    db=new Database(dbPath,{readonly:true});const rows=db.prepare('SELECT * FROM lifelog_file_activities ORDER BY id').all()
    assert(rows.some(x=>x.action==='create'&&x.relative_path==='fixture.txt'))
    assert(rows.some(x=>x.action==='delete'&&x.relative_path==='renamed.txt'))
    assert(rows.every(x=>x.user_likely===null&&x.confidence==='unknown'&&x.observed===1))
    assert(rows.every(x=>x.file_path.toLowerCase().startsWith(root.toLowerCase()+path.sep)))
    assert.equal(db.pragma('integrity_check',{simple:true}),'ok')
    console.log('PASS native filesystem events through bounded buffer into compatible SQLite records')
  }finally{if(child.exitCode===null)child.kill();db?.close();fs.rmSync(dir,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1})
