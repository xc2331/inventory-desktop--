'use strict'
const assert=require('assert')
const net=require('net')
const path=require('path')
const {spawn}=require('child_process')
const {pipeNameForDataDir,requestControl}=require('../background/control-client')

;(async()=>{
  const exe=process.argv[2]
  if(!exe) throw new Error('compiled native test executable required')
  const pipe=pipeNameForDataDir(`C:\\LifeLog\\PipeTest-${process.pid}-${Date.now()}`)
  const child=spawn(path.resolve(exe),[pipe],{windowsHide:true,stdio:['ignore','pipe','pipe']})
  let output='',errors=''
  child.stdout.on('data',x=>{output+=x});child.stderr.on('data',x=>{errors+=x})
  try {
    const until=Date.now()+5000
    while(!output.includes('ready') && Date.now()<until) await new Promise(r=>setTimeout(r,20))
    assert(output.includes('ready'),`native server not ready: ${errors}`)
    const rejected=await new Promise((resolve,reject)=>{const s=net.createConnection(pipe);let data='';s.on('connect',()=>s.write('{"version":1,"command":"shutdown","extra":true}\n'));s.on('data',x=>{data+=x;if(data.includes('\n')){s.destroy();resolve(JSON.parse(data))}});s.on('error',reject)})
    assert.equal(rejected.ok,false)
    for(const command of ['status','pause','resume','reload-config','show']) {
      let result
      try { result=await requestControl({pipeName:pipe,command}) } catch (error) { error.message=`${command}: ${error.message}`; throw error }
      assert.equal(result.ok,true);assert.equal(result.command,command)
    }
    for(let i=0;i<50;i++) assert.equal((await requestControl({pipeName:pipe,command:'status'})).ok,true)
    const exit=new Promise(resolve=>child.once('close',resolve))
    let result
    try { result=await requestControl({pipeName:pipe,command:'shutdown'}) } catch (error) { error.message=`shutdown: ${error.message}; ${errors}`; throw error }
    assert.equal(result.ok,true);assert.equal(await exit,0)
    const idlePipe=pipeNameForDataDir(`C:\\LifeLog\\PipeIdle-${process.pid}-${Date.now()}`)
    const idle=spawn(path.resolve(exe),[idlePipe,'500'],{windowsHide:true,stdio:['ignore','pipe','pipe']});let idleOut='';idle.stdout.on('data',x=>{idleOut+=x})
    try{
      const deadline=Date.now()+5000;while(!idleOut.includes('ready')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));assert(idleOut.includes('ready'))
      const socket=net.createConnection(idlePipe);socket.on('error',()=>{});await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject)})
      const started=Date.now(),code=await new Promise(resolve=>idle.once('close',resolve));socket.destroy();assert.equal(code,0);assert(Date.now()-started<2000)
    }finally{if(idle.exitCode===null)idle.kill()}
    console.log('PASS native named pipe round-trip, malformed request and cancellation of stalled client')
  } finally { if(child.exitCode===null) child.kill() }
})().catch(e=>{console.error(e.message);process.exitCode=1})
