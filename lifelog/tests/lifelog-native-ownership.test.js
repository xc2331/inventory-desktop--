'use strict'
const assert=require('assert'),path=require('path')
const {spawn,spawnSync}=require('child_process')
const exe=process.argv[2];if(!exe)throw Error('compiled ownership test executable required')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
;(async()=>{
  const dir=`C:\\LifeLog\\Ownership-${process.pid}-${Date.now()}`
  const holder=spawn(path.resolve(exe),['hold',dir],{windowsHide:true,stdio:['pipe','pipe','pipe']});let out='';holder.stdout.on('data',x=>{out+=x})
  try{
    const until=Date.now()+5000;while(!out.includes('acquired')&&Date.now()<until)await wait(20);assert(out.includes('acquired'))
    const busy=spawnSync(path.resolve(exe),['try',dir],{encoding:'utf8',windowsHide:true});assert.equal(busy.status,10)
    const exit=new Promise(r=>holder.once('close',r));holder.stdin.end('stop\n');assert.equal(await exit,0)
    const free=spawnSync(path.resolve(exe),['try',dir],{encoding:'utf8',windowsHide:true});assert.equal(free.status,0)
    console.log('PASS per-directory native single-owner lock and release')
  }finally{if(holder.exitCode===null)holder.kill()}
})().catch(e=>{console.error(e);process.exitCode=1})
