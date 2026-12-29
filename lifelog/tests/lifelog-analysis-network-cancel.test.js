'use strict'
const assert = require('assert')
const http = require('http')
const { chatCompletion } = require('../../electron/ai-service')

;(async()=>{
  let received
  const requestSeen = new Promise(resolve=>{received=resolve})
  const server = http.createServer((req,_res)=>{req.resume();req.on('end',received)})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  try {
    const controller=new AbortController()
    const request=chatCompletion({provider:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,key:'fixture',model:'mock'},
      messages:[{role:'user',content:'fixture'}],signal:controller.signal})
    await requestSeen
    const start=Date.now();controller.abort();const result=await request
    assert.equal(result.cancelled,true);assert.equal(result.retryable,false);assert(Date.now()-start<1000)
    console.log('PASS loopback HTTP request cancels within one second')
  } finally {
    server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve))
  }
})().catch(e=>{console.error(e);process.exitCode=1})
