'use strict'
const fs=require('fs'),path=require('path'),assert=require('assert')
;(async()=>{
 const dir=process.argv[2]
 if(!/^lifelog13a-[a-f0-9-]{36}$/.test(path.basename(dir)))throw Error('isolated profile required')
 const port=Number(fs.readFileSync(path.join(dir,'DevToolsActivePort'),'utf8').split('\n')[0])
 const pages=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
 const page=pages.find(x=>x.type==='page'&&x.url.startsWith('http://localhost:5173/'))||pages.find(x=>x.type==='page'&&x.url.startsWith('http://127.0.0.1:5173/'))
 assert(page,'isolated development page not found')
 const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
 let id=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}}
 const send=(method,params={})=>new Promise(resolve=>{const n=++id;pending.set(n,resolve);ws.send(JSON.stringify({id:n,method,params}))})
 const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.result.exceptionDetails)throw Error(r.result.exceptionDetails.text);return r.result.result.value}
 try{
  const res=await evaluate(`(async()=>{const wait=()=>new Promise(r=>setTimeout(r,1500));let b=[...document.querySelectorAll('button')].find(x=>x.title==='LifeLog'||x.textContent.trim()==='LifeLog');if(!b)return 'missing LifeLog';b.click();await wait();b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('添加活动'));if(!b)return document.body.innerText.slice(-500);b.click();await wait();return document.body.innerText.includes('活动名称')?'ready':'missing form'})()`)
  assert.equal(res,'ready',res)
  const snap=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  fs.mkdirSync('lifelog/tests/logs/13a',{recursive:true});fs.writeFileSync('lifelog/tests/logs/13a/manual-form.png',Buffer.from(snap.result.data,'base64'))
  const result=await evaluate(`(async()=>{const fields=[...document.querySelectorAll('input')];const set=(e,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,v);e.dispatchEvent(new Event('input',{bubbles:true}))};let title=fields.find(e=>e.required&&e.type==='text');if(!title)return 'missing title';set(title,'隔离测试会议');let select=[...document.querySelectorAll('select')].find(e=>[...e.options].some(o=>o.value==='exclude-manual'));Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'exclude-manual');select.dispatchEvent(new Event('change',{bubbles:true}));[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='保存').click();await new Promise(r=>setTimeout(r,2000));return document.body.innerText.includes('隔离测试会议')})()`)
  assert.equal(result,true);console.log('PASS isolated manual activity UI save and screenshot')
 }finally{ws.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
