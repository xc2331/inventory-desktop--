'use strict'
// Controlled end-to-end test: screenshots contain only this test's own windows;
// the OpenAI-compatible server is a local canned-response stub, not a model.
const { app, BrowserWindow, nativeImage } = require('electron')
const http = require('http')
const assert = require('assert')
const Database = require('better-sqlite3')
const { VisionService, normalizeConfig, authorizationFingerprint } = require('../vision')
const { WindowCapture } = require('../../electron/lifelog-window-capture')
const path = require('path')
const fs = require('fs')
const { spawn } = require('child_process')
const isChild = process.argv.includes('--fixture-child')
const testProfile = path.join(process.cwd(), '.vision-acceptance', isChild ? 'fixture-child-profile' : 'fixture-profile')
fs.mkdirSync(testProfile, { recursive: true })
app.setPath('userData', testProfile)
app.commandLine.appendSwitch('in-process-gpu')
const fixtures = [
  { theme: '修复库存筛选', text: '编程：检查 inventory.js 中的筛选逻辑，排查列表更新。', color:'#d5eedd', rgb:[213,238,221] },
  { theme: '讨论任务聚合', text: 'AI 对话：讨论跨软件任务归并与证据来源。', color:'#eed5dd', rgb:[238,213,221] },
  { theme: '阅读视觉识别论文', text: '论文阅读：阅读视觉模型和文字识别方法。', color:'#d5ddee', rgb:[213,221,238] },
  { theme: '制作项目汇报', text: 'PPT 制作：整理项目背景、进度和后续计划。', color:'#eee8d5', rgb:[238,232,213] }
]
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function childMain() {
  await app.whenReady()
  const win = new BrowserWindow({ width:1000, height:680, show:true, webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:false} })
  process.on('message', async msg => {
    if (msg.stop) { win.destroy(); app.quit(); return }
    try {
      await win.loadURL(msg.url); win.show(); win.focus(); await delay(1200)
      const handle=win.getNativeWindowHandle(), hwnd=Number(handle.length===8 ? handle.readBigUInt64LE() : handle.readUInt32LE())
      process.send({ hwnd, title:win.getTitle() })
    } catch(e) { process.send({ error:e.message }) }
  })
  process.send({ ready:true })
}
async function main() {
  await app.whenReady()
  let count = 0, badRequest = false
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && /^\/fixture\/[0-3]$/.test(req.url)) {
      const i = Number(req.url.slice(-1)), f = fixtures[i], title = `LifeLog acceptance ${i+1}`
      const html = `<html><head><meta charset="utf-8"><title>${title}</title></head><body style="font:28px sans-serif;padding:60px;background:${f.color};color:#203b2e"><h1>${f.theme}</h1><p>${f.text}</p><p>LifeLog 视觉采集测试 ${i+1}</p></body></html>`
      res.writeHead(200, {'content-type':'text/html; charset=utf-8'}); res.end(html); return
    }
    const chunks=[]; req.on('data', c=>chunks.push(c)); req.on('end',()=>{
      try {
        const body=JSON.parse(Buffer.concat(chunks).toString())
        const part=body.messages.at(-1).content.find(x=>x.type==='image_url')
        if (!part?.image_url?.url?.startsWith('data:image/jpeg;base64,')) badRequest=true
        const image=nativeImage.createFromDataURL(part.image_url.url), size=image.getSize(), pixels=image.toBitmap()
        const pos=(Math.floor(size.height*0.8)*size.width + Math.floor(size.width*0.5))*4
        const rgb=[pixels[pos+2],pixels[pos+1],pixels[pos]]
        if (fixtures[count].rgb.some((v,i)=>Math.abs(v-rgb[i])>25)) badRequest=true
        const item=fixtures[count++]
        res.writeHead(200, {'content-type':'application/json'})
        res.end(JSON.stringify({model:'local-stub',choices:[{message:{content:JSON.stringify({theme:item.theme,content:item.text,confidence:'low'})}}]}))
      } catch (_) { badRequest=true; res.writeHead(400); res.end('{}') }
    })
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const db=new Database(':memory:')
  const config=normalizeConfig({enabled:true,uploadAuthorized:true,intervalMinutes:30,dailyLimit:40,visualProviderId:'stub'})
  const settings={aiProviders:[{id:'stub',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'local-stub',key:''}],lifelogVision:config}
  settings.lifelogVision.authorizationFingerprint=authorizationFingerprint(config,settings.aiProviders)
  let sample
  const lifelog={state:()=>({state:'active'}),gate:()=>({suspended:false}),provider:{sample:()=>({ok:true,window:{windowId:sample.windowId,pid:sample.pid,title:sample.title}})}}
  const capture=new WindowCapture()
  const service=new VisionService({lifelog,getDb:()=>db,getSettings:()=>settings,getSessionId:()=> 'fixture',capturer:capture,cacheDir:require('path').join(app.getPath('temp'),'lifelog-unused-fixture')})
  service.scheduler.waitMs=0
  const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE
  const child=spawn(process.execPath,[__filename,'--fixture-child'],{env,stdio:['ignore','ignore','pipe','ipc'],windowsHide:true})
  child.stderr.on('data', data => process.stderr.write(data))
  process.on('exit',()=>{try{child.kill()}catch(_){}})
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('fixture start timeout')),15000);child.once('message',m=>{clearTimeout(timer);m.ready?resolve():reject(new Error('fixture not ready'))});child.once('exit',code=>{clearTimeout(timer);reject(new Error(`fixture exited ${code}`))})})
  for (let i=0;i<fixtures.length;i++) {
    const f=fixtures[i], title=`LifeLog acceptance ${i+1}`
    const info=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('fixture timeout')),15000);child.once('message',m=>{clearTimeout(timer);m.error?reject(new Error(m.error)):resolve(m)});child.send({url:`http://127.0.0.1:${server.address().port}/fixture/${i}`})})
    assert.equal(info.title,title)
    sample={app:`fixture-${i}`,pid:child.pid,windowId:info.hwnd,title,state:'active',context:{projectPath:`C:/fixture/${i}`}}
    await service.handle(sample)
    if (service.lastError) console.log(JSON.stringify({ fixture:i+1, error:service.lastError, hwnd:info.hwnd }))
  }
  const rows=db.prepare('SELECT status,result_json,calls,duration_ms,cpu_ms,rss_delta FROM lifelog_visual_observations ORDER BY id').all()
  assert.equal(count,4);assert.equal(badRequest,false);assert.equal(rows.length,4);assert(rows.every(r=>r.status==='complete'&&r.calls===1))
  console.log(JSON.stringify({kind:'simulated-api-real-window',scenarios:rows.map(r=>({theme:JSON.parse(r.result_json).inferred.theme,calls:r.calls,latencyMs:r.duration_ms,cpuMs:r.cpu_ms,rssDelta:r.rss_delta})),totalCalls:count}))
  child.send({stop:true});capture.close();server.close();db.close();app.quit()
}
(isChild ? childMain() : main()).catch(e=>{ console.error(e.stack||e);app.exit(1) })
