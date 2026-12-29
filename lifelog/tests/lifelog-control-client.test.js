'use strict'
const assert=require('assert')
const net=require('net')
const {pipeNameForDataDir,requestControl}=require('../background/control-client')

;(async()=>{
  const pipe=pipeNameForDataDir('C:\\LifeLog\\Fixture')
  assert.equal(pipe,pipeNameForDataDir('c:/lifelog/fixture/'))
  assert.notEqual(pipe,pipeNameForDataDir('C:\\LifeLog\\Other'))
  assert.throws(()=>pipeNameForDataDir('relative'),/absolute/)
  let count=0
  const server=net.createServer(socket=>{let text='';socket.on('data',chunk=>{
    text+=chunk;if(!text.includes('\n'))return
    const request=JSON.parse(text);count++;assert.deepEqual(request,{version:1,command:'status'})
    socket.write('{"version":1,');setImmediate(()=>socket.end('"ok":true,"state":"idle"}\n'))
  })})
  await new Promise((resolve,reject)=>server.once('error',reject).listen(pipe,resolve))
  try {
    const result=await requestControl({pipeName:pipe,command:'status'})
    assert.equal(result.ok,true);assert.equal(result.state,'idle');assert.equal(count,1)
    await assert.rejects(()=>requestControl({pipeName:pipe,command:'unknown'}),/unsupported/)
    await assert.rejects(()=>requestControl({pipeName:'\\\\server\\pipe\\lifelog-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',command:'status'}),/local/)
    const ctrl=new AbortController();ctrl.abort()
    await assert.rejects(()=>requestControl({pipeName:pipe,command:'status',signal:ctrl.signal}),e=>e.code==='ABORT_ERR')
    console.log('PASS local named-pipe framing, validation and cancellation')
  } finally { await new Promise(resolve=>server.close(resolve)) }
})().catch(e=>{console.error(e);process.exitCode=1})
