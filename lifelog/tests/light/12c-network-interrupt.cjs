'use strict'
const http=require('http'),assert=require('assert'),{performance}=require('perf_hooks')
const {chatCompletion}=require('../../../electron/ai-service')
;(async()=>{
 let notify
 const server=http.createServer((req,res)=>{req.resume();req.on('end',()=>{notify?.();setTimeout(()=>{if(!res.destroyed){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:'{}'}}]}))}},10000)})})
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const timings=[]
 try{
  for(let i=0;i<10;i++){
   const seen=new Promise(r=>{notify=r})
   const c=new AbortController()
   const request=chatCompletion({provider:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,key:'fixture',model:'mock'},messages:[{role:'user',content:'fixture'}],signal:c.signal})
   await seen
   const t=performance.now();c.abort();const result=await request;const ms=performance.now()-t
   assert(result.cancelled&&!result.retryable&&ms<1000);timings.push(Math.round(ms*100)/100)
  }
  console.log(JSON.stringify({case:'network abort, not physical input',runs:timings,maxMs:Math.max(...timings)}))
 }finally{server.closeAllConnections?.();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
