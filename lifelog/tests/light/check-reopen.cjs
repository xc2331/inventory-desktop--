// Run only against the isolated acceptance profile launched with --remote-debugging-port=0.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
async function main() {
  const dir = process.argv[2]
  assert.match(path.basename(dir), /^(?:light|b2)-[0-9a-f-]{36}$/)
  const port = Number(fs.readFileSync(path.join(dir,'DevToolsActivePort'),'utf8').split('\n')[0])
  const targets = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()
  const page = targets.find(t=>t.type==='page' && decodeURI(t.url).includes(path.basename(dir)+'/app/resources/app.asar/dist/index.html'))
  assert(page,'isolated packaged renderer missing')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject})
  try {
    socket.send(JSON.stringify({id:2,method:'Page.bringToFront'}))
    const expression = `(async()=>{
      const wait=()=>new Promise(r=>setTimeout(r,1200))
      const click=(name)=>Array.from(document.querySelectorAll('button')).reverse().find(b=>b.textContent.trim()===name||b.title===name)?.click()
      click('LifeLog')
      await wait()
      await wait()
      const tab=Array.from(document.querySelectorAll('button')).filter(b=>b.textContent.includes('设置')).pop()
      tab.focus()
      tab.click()
      await wait()
      await wait()
      const status=await window.lingguang.lifelog.collectorStatus()
      const files=status.channels.files.count
      if(!document.body.innerText.includes('采集通道'))return {files,overview:document.body.innerText.includes('有效活动时长'),tab:tab.className}
      const counts=[...document.querySelectorAll('span')].map(s=>s.textContent.trim()).filter(s=>/^今日\\s*\\d+\\s*条$/.test(s))
      const archive={}
      if (location.protocol==='file:' && ${JSON.stringify(process.argv.includes('--mock-b2') && path.basename(dir).startsWith('b2-'))}) {
        const api=window.lingguang.lifelogSummary
        const draft=await api.generate({kind:'day',providerId:'b2',includeWorkEvidence:true})
        archive.generated=draft.ok
        if(draft.ok){
          const saved=await api.confirm({draftId:draft.draftId})
          archive.confirmed=saved.ok
          if(saved.ok){
            const history=await api.get({id:saved.saved.id})
            archive.read=history.ok
            archive.visual=JSON.stringify(history.row.body).includes('visual_model')
          }
        }else archive.error=draft.error
      }
      return {archive,files,windows:status.channels.window.count,running:status.running,counts,settings:document.body.innerText.includes('采集通道'),visible:counts.includes('今日 '+files+' 条')}
    })()`
    const reply = await new Promise((resolve,reject)=>{
      socket.onmessage=e=>{const msg=JSON.parse(e.data);if(msg.id===1)resolve(msg.result)}
      socket.onerror=reject
      socket.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}))
    })
    const result=reply.result.value
    console.log(result)
    assert(result.running && result.files>=(process.argv.includes('--mock-b2')?0:30) && result.windows>0 && result.visible)
  } finally {socket.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
