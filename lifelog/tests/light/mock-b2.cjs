const http=require('node:http'),fs=require('node:fs'),path=require('node:path')
const {normalizeConfig,authorizationFingerprint}=require('../../vision')
const dir=process.argv[2]
if (!/^b2-[a-f\d-]{36}$/.test(path.basename(dir)))throw Error('Use isolated profile')
const log=entry=>fs.appendFileSync(path.join(dir,'requests.jsonl'),JSON.stringify({at:Date.now(),...entry})+'\n')
const server=http.createServer(async(req,res)=>{
 if(req.method==='GET'){
   res.setHeader('Content-Type','text/html; charset=utf-8')
   return res.end('<title>LifeLog B2 Inventory filtering</title><h1>LifeLog B2 Inventory filtering</h1><p>Review stock filter logic and tests in inventory.js</p><pre>const available = rows.filter(row =&gt; row.stock &gt; 0)</pre>')
 }
 let body=''
 for await(const part of req)body+=part
 const image=body.match(/data:image\/jpeg;base64,([^"]+)/)
 const request=JSON.parse(body)
 let evidence=[]
 for(const m of request.messages||[]){
   if(m.role!=='user'||typeof m.content!=='string')continue
   try{evidence=JSON.parse(m.content.slice(m.content.indexOf('{'))).workEvidence?.tasks||[]}catch{}
 }
 const task=evidence.find(t=>t.visual?.length)?.id
 let result
 if(image){
   const jpeg=Buffer.from(image[1],'base64')
   if(jpeg.readUInt16BE()!==0xffd8){res.writeHead(400);return res.end()}
   log({kind:'vision',bytes:jpeg.length})
   result={theme:'库存筛选逻辑检查',project:'Inventory',content:'检查库存数量筛选条件',document:'inventory.js',action:'阅读代码',confidence:'high'}
   await new Promise(resolve=>setTimeout(resolve,3500))
 }else{
   log({kind:'report',task,visual:body.includes('库存筛选')})
   result={headline:'检查库存筛选逻辑',workItems:[{theme:'库存筛选逻辑检查',category:'开发',content:'检查库存数量筛选条件',progressStatus:'inferred',taskIds:[task]}],timeDistribution:'活动主要集中于代码检查',uncertainties:['进度尚未确认']}
 }
 res.setHeader('Content-Type','application/json')
 res.end(JSON.stringify({model:'mock',choices:[{message:{role:'assistant',content:JSON.stringify(result)},finish_reason:'stop'}]}))
})
const restart=process.argv.includes('--restart')
server.listen(restart?Number(fs.readFileSync(path.join(dir,'port'))):0,'127.0.0.1',()=>{
 if(restart)return
 const port=server.address().port
 const aiProviders=[{id:'b2',name:'B2 Mock',baseUrl:'http://127.0.0.1:'+port+'/v1',key:'fixture',model:'mock'}]
 const cfg=normalizeConfig({enabled:true,uploadAuthorized:true,visualProviderId:'b2',dailyLimit:1})
 fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({lifelogBrowserUrl:true,lifelogVision:{...cfg,authorizationFingerprint:authorizationFingerprint(cfg,aiProviders)},aiProviders,aiActiveProviderId:'b2',lifelogFileWatchRoots:[path.join(dir,'watch')]}),{flag:'wx'})
 fs.writeFileSync(path.join(dir,'port'),String(port))
})
setTimeout(()=>server.close(),1800000)
