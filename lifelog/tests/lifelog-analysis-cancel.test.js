'use strict'
const assert = require('assert')
const { chatCompletion } = require('../../electron/ai-service')

;(async () => {
  const provider = {baseUrl:'http://127.0.0.1/v1',key:'fixture',model:'mock'}
  const messages = [{role:'user',content:'fixture'}]
  const already = new AbortController(); already.abort()
  let called = false
  const pre = await chatCompletion({provider,messages,signal:already.signal,fetchImpl:async()=>{called=true}})
  assert.equal(called,false); assert.equal(pre.cancelled,true); assert.equal(pre.retryable,false)

  const ctrl = new AbortController(), started = Date.now()
  const pending = chatCompletion({provider,messages,signal:ctrl.signal,fetchImpl:(_url, opts)=>new Promise((_resolve,reject)=>{
    opts.signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})),{once:true})
  })})
  setImmediate(()=>ctrl.abort())
  const result = await pending
  assert.equal(result.cancelled,true); assert.equal(result.retryable,false); assert.equal(result.timeout,false)
  assert(Date.now()-started < 1000)

  const duringBody = new AbortController()
  const body = chatCompletion({provider,messages,signal:duringBody.signal,fetchImpl:async()=>({ok:true,status:200,text:()=>new Promise((_r,reject)=>{
    duringBody.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true})
  })})})
  setImmediate(()=>duringBody.abort())
  assert.equal((await body).cancelled,true)
  console.log('PASS AI request cancellation before fetch, during request and during response body')
})().catch(e=>{console.error(e);process.exitCode=1})
