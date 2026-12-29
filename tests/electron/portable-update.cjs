// Run with node --test tests/electron/portable-update.cjs. Never query a live update feed.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')
const stub = { app:{getVersion:()=> '3.0.0'}, ipcMain:{handle(){}} }
const mod = require.resolve('electron')
const original = require.cache[mod]
require.cache[mod] = {exports:stub,loaded:true}
const {Updater,portableRelease} = require('../../electron/updater')
if (original) require.cache[mod] = original
else delete require.cache[mod]

const zip = {filename:'inventory.zip',downloadUrl:'https://example.invalid/inventory.zip',sha512:'ac'.repeat(64)}
function updater(fetchInfo){
  const u = new Updater(()=>null,()=>assert.fail('unexpected exit'),{folderMode:true,fetchInfo})
  u.getSettings = () => ({autoCheckUpdate:true})
  u.getSourcesInPriorityOrder = () => [{name:'test',id:'test'}]
  u.sent = []
  u.send = (event,data)=>u.sent.push({event,data})
  return u
}
test('更新检查尊重延迟期间的设置变化，手动与自动查询共用一次请求',async()=>{
  let calls=0, enabled=true
  const u = updater(async()=>{calls++;return {version:'3.0.0',filename:'old.exe'}})
  u.getSettings = () => ({autoCheckUpdate:enabled})
  u.scheduleAutoCheck(2)
  enabled=false
  await wait(40)
  assert.equal(calls,0)
  enabled=true
  u.scheduleAutoCheck(2)
  await wait(40)
  assert.equal(calls,1)
  assert.equal(u.sent.length,0)
  await Promise.all([u.checkForUpdates(true),u.checkForUpdates(false)])
  assert.equal(calls,2)
  assert.equal(u.sent[0].event,'notAvailable')
})
test('文件夹版禁止直接安装单个 EXE，无可用 ZIP 引导到发布页', async()=>{
  const u=updater(async()=>({version:'3.0.1',filename:'a.exe'}))
  await u.checkForUpdates()
  assert.equal(u.sent[0].event,'available')
  assert.ok(u.sent[0].data.manualUrls)
  assert.equal(u.latestInfo,null)
  assert.equal(u.installDownloaded().ok,false)
  assert.throws(()=>u.install('old.exe'),/禁止/)
})
test('只接受包含有效摘要和安全文件名的便携 ZIP',async()=>{
  for(const bad of [{filename:'../wrong.zip'},{sha512:'x'},{downloadUrl:'http://example.invalid'}]){
    assert.equal(portableRelease({...zip,...bad}),null)
  }
  const u=updater(async()=>({version:'3.0.1',filename:'old.exe',portableZip:zip,_source:{type:'github'}}))
  await u.checkForUpdates()
  assert.equal(u.latestInfo.filename,zip.filename)
  assert.equal(u.sent[0].data.manualUrls,null)
  assert.equal(u.sent[0].data.downloadUrl,zip.downloadUrl)
})
