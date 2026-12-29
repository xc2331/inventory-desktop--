'use strict'
const fs=require('fs'),path=require('path'),assert=require('assert')
;(async()=>{
 const dir=process.argv[2];assert(/^lifelog-auto-host-[a-f0-9-]{36}$/.test(path.basename(dir)))
 const port=Number(fs.readFileSync(path.join(dir,'DevToolsActivePort'),'utf8').split('\n')[0])
 const pages=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
 const page=pages.find(p=>p.type==='page'&&/^http:\/\/(localhost|127\.0\.0\.1):5173\//.test(p.url));assert(page,'isolated dev page missing')
 const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
 let id=0;const pending=new Map();ws.onmessage=e=>{const v=JSON.parse(e.data);if(pending.has(v.id)){pending.get(v.id)(v);pending.delete(v.id)}}
 const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;const t=setTimeout(()=>reject(Error(`Timed out: ${method}`)),8000);pending.set(n,v=>{clearTimeout(t);resolve(v)});ws.send(JSON.stringify({id:n,method,params}))})
 const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.result.exceptionDetails)throw Error(r.result.exceptionDetails.text);return r.result.result.value}
 const snap=async name=>{const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(`lifelog/tests/logs/13a/${name}.png`,Buffer.from(r.result.data,'base64'))}
 const click=async label=>evaluate(`(async()=>{const b=[...document.querySelectorAll('button')].filter(x=>x.title===${JSON.stringify(label)}||x.textContent.trim()===${JSON.stringify(label)}).pop();if(!b)return false;b.click();await new Promise(r=>setTimeout(r,1600));return true})()`)
 try{
  assert(await click('LifeLog'));assert(await click('设置'))
  let text=await evaluate('document.body.innerText');assert(text.includes('自动工作报告'),'auto settings missing')
  await snap('auto-settings-dev')
  assert(await click('AI 工作报告'))
  assert(await evaluate(`(async()=>{let s=[...document.querySelectorAll('summary')].find(x=>x.textContent.includes('未归档草稿'));if(!s)return false;s.click();await new Promise(r=>setTimeout(r,300));let b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='打开');if(!b)return false;b.click();await new Promise(r=>setTimeout(r,1500));return document.body.innerText.includes('测试讨论')})()`),'automatic draft missing')
  await snap('auto-draft-dev')
  console.log('PASS real automatic draft and settings rendered in isolated development UI')
 }finally{ws.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
