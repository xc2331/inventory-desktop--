'use strict'
const http=require('http'),assert=require('assert')
const {VisionService,normalizeConfig}=require('../../vision')
const {chatCompletion}=require('../../../electron/ai-service')
;(async()=>{
 let count=0
 const server=http.createServer((req,res)=>{req.resume();req.on('end',()=>{
  count++
  const content=count===1?'screen OCR text':count===2?'visible code':JSON.stringify({theme:'stock filter',content:'review condition',action:'reading',confidence:'medium'})
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({choices:[{message:{role:'assistant',content}}]}))
 })})
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 try {
  const provider={id:'local',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'mock',key:'fixture'}
  const cfg=normalizeConfig({enabled:true,uploadAuthorized:true,mode:'combined',ocrEnabled:true,ocrProviderId:'local',visualProviderId:'local',textProviderId:'local'})
  const service=new VisionService({getSettings:()=>({aiProviders:[provider],lifelogVision:cfg})})
  const result=await service.recognize(Buffer.from('test-only-placeholder'),cfg,async(p,m)=>{
   const r=await chatCompletion({provider:p,messages:m,timeoutMs:5000});assert(r.ok);return r.text
  },()=>true)
  assert.equal(count,3);assert.equal(result.theme,'stock filter');assert.equal(result.content,'review condition')
  console.log('PASS combined OCR, vision and text requests against local Mock API (test bytes, no screenshot)')
 }finally{server.closeAllConnections?.();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
