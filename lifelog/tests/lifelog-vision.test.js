'use strict'
const assert = require('assert')
const Database = require('better-sqlite3')
const { VisionService, normalizeConfig, authorizationFingerprint } = require('../vision')
const { VisionScheduler } = require('../vision/scheduler')
const { associateVisual } = require('../vision/associate')
const { EventEmitter } = require('events')

async function run() {
  const config = normalizeConfig({ enabled: true, uploadAuthorized: true, intervalMinutes: 30, dailyLimit: 1, visualProviderId: 'v' })
  const sample = { app:'Code', pid: 5, windowId: 10, title:'demo', state:'active', context:{projectPath:'C:/proj'} }
  const s = new VisionScheduler(), history = { count: 0, lastByKey: () => 0 }
  assert.equal(s.observe(sample, 1000, config, history), false)
  assert.equal(s.observe(sample, 120999, config, history), false)
  assert.equal(s.observe(sample, 121000, config, history), true)
  assert.equal(s.observe({ ...sample, state:'idle' }, 121001, config, history), false)
  assert.equal(s.observe(sample, 241001, config, { ...history, count:1 }), false)
  assert.equal(s.observe({ ...sample, app:'Bitwarden' }, 241002, config, history), false)
  const s2 = new VisionScheduler({waitMs:120000})
  assert.equal(s2.observe(sample,1000,config,history),false)
  assert.equal(s2.observe({...sample,app:'Browser'},120000,config,history),false)
  assert.equal(s2.observe(sample,121000,config,history),false)
  assert.equal(s2.observe(sample,241000,config,{...history,lastByKey:()=>240000}),false)
  assert.equal(s2.observe({...sample,context:{projectPath:'C:/other'}},242000,config,history),false)
  assert.equal(s2.observe({...sample,context:{projectPath:'C:/other'}},362000,config,history),true)
  const db = new Database(':memory:')
  const settings = { aiProviders:[{ id:'v', baseUrl:'http://localhost:1234/v1', model:'vision', key:'' }], lifelogVision: config }
  settings.lifelogVision.authorizationFingerprint = authorizationFingerprint(config, settings.aiProviders)
  let calls = 0, captures = 0, state = 'active'
  const lifelog = { state:()=>({state}), gate:()=>({suspended:false}), provider:{sample:()=>({ok:true,window:{windowId:10,pid:5,title:'demo'}})} }
  const thumbnail = { isEmpty:()=>false, resize:()=>({toBitmap:()=>Buffer.from(Array.from({length:256},(_,i)=>i%4===3?255:i%8===0?20:150))}), toJPEG:()=>Buffer.from('test image') }
  const svc = new VisionService({ lifelog, getDb:()=>db, getSettings:()=>settings, getSessionId:()=> 's', capturer:{capture:async()=>{captures++;return thumbnail}}, cacheDir:'unused', chat:async()=>{calls++; return {ok:true,text:'{"theme":"Review implementation","content":"Visible code"}'}} })
  svc.scheduler.waitMs=0
  await svc.handle(sample)
  assert.equal(calls,1); assert.equal(captures,1)
  assert.equal(svc.status().count,1); assert.equal(svc.status().calls,1)
  assert.equal(db.prepare('select status from lifelog_visual_observations').get().status,'complete')
  await svc.handle(sample); assert.equal(calls,1)
  settings.aiProviders[0].baseUrl='http://localhost:9999/v1'
  svc.changed(); await svc.handle(sample); assert.equal(calls,1)
  state='locked'; svc.changed(); await svc.handle(sample); assert.equal(captures,1)
  const events = new EventEmitter()
  events.onSample = handler => { events.on('sample', handler); return () => events.removeListener('sample', handler) }
  const guarded = new VisionService({lifelog:events,getDb:()=>db,getSettings:()=>settings,capturer:{close(){}},cacheDir:'unused'})
  guarded.start(); guarded.scheduler.current={key:'fixture',since:1}; events.emit('sample-error',new Error('unavailable'))
  assert.equal(guarded.scheduler.current,null); guarded.stop(); assert.equal(events.listenerCount('sample-error'),0)
  // A failed request must not mark its image as recognized or start the success cooldown.
  const retryDb = new Database(':memory:')
  const retryConfig = normalizeConfig({ enabled:true, uploadAuthorized:true, dailyLimit:40, visualProviderId:'v' })
  const retrySettings = { aiProviders:[{ id:'v', baseUrl:'http://localhost:1234/v1', model:'vision' }], lifelogVision:retryConfig }
  retryConfig.authorizationFingerprint = authorizationFingerprint(retryConfig, retrySettings.aiProviders)
  let attempts = 0
  state = 'active'
  const retryService = new VisionService({ lifelog, getDb:()=>retryDb, getSettings:()=>retrySettings, capturer:{capture:async()=>thumbnail}, cacheDir:'unused', chat:async()=>++attempts === 1 ? {ok:false,retryable:false} : {ok:true,text:'{"theme":"Review implementation"}'} })
  retryService.scheduler.waitMs = 0
  await retryService.handle(sample)
  assert.equal(retryDb.prepare('SELECT status FROM lifelog_visual_observations').get().status, 'error')
  assert.equal(retryService.lastHash.size, 0)
  assert.equal(retryService.store.history(Date.now()).lastByKey('code\u0000c:/proj'), 0)
  retryService.nextCheck.clear() // Simulate expiry of the bounded retry delay.
  await retryService.handle(sample)
  assert.equal(attempts, 2)
  assert.equal(retryDb.prepare("SELECT count(*) n FROM lifelog_visual_observations WHERE status='complete'").get().n, 1)
  assert.equal(retryService.lastHash.size, 1)
  retryDb.close()
  for (const [mode, expected] of [['ocr_text',['ocr','text']], ['combined',['ocr','v','text']]]) {
    const modeDb = new Database(':memory:')
    const modeConfig = normalizeConfig({enabled:true,uploadAuthorized:true,dailyLimit:40,mode,ocrEnabled:true,visualProviderId:'v',ocrProviderId:'ocr',textProviderId:'text'})
    const providers = ['v','ocr','text'].map(id=>({id,baseUrl:'http://127.0.0.1/v1',model:id,key:''}))
    const modeSettings={aiProviders:providers,lifelogVision:modeConfig}
    modeConfig.authorizationFingerprint=authorizationFingerprint(modeConfig,providers)
    const used=[]
    state='active'
    const modeService = new VisionService({lifelog,getDb:()=>modeDb,getSettings:()=>modeSettings,getSessionId:()=> 's',capturer:{capture:async()=>thumbnail},cacheDir:'unused',chat:async({provider})=>{used.push(provider.id);return {ok:true,text:provider.id === 'text' ? '{"theme":"Discuss task aggregation"}' : 'visible text'}}})
    modeService.scheduler.waitMs=0
    await modeService.handle(sample)
    assert.deepEqual(used,expected)
    assert.equal(modeService.status().calls,expected.length)
    assert.equal(modeDb.prepare('select status from lifelog_visual_observations').get().status,'complete')
    modeDb.close()
  }
  const task={projectPath:'C:/proj',segments:[{windowId:10,sessionId:'s',start:100,end:200}],visualEvidence:[],activeMs:100,apps:['Code'],files:[],operations:[],pages:[],git:[],evidence:[],start:100,end:200}
  const row={id:3,ts:150,window_id:10,session_id:'s',mode:'vision',result_json:'{"inferred":{"theme":"Review implementation"}}'}
  const linked=associateVisual([task],[row]); assert.equal(linked[0].visualEvidence.length,1); assert.equal(linked[0].activeMs,100)
  assert.equal(associateVisual([task],[{...row,ts:200}])[0].visualEvidence.length,1)
  assert.equal(associateVisual([task],[{...row,ts:201}])[0].visualEvidence.length,0)
  const boundaryTask={...task,projectPath:'C:/other',segments:[{windowId:10,sessionId:'s',start:200,end:300}]}
  assert(associateVisual([task,boundaryTask],[{...row,ts:200}]).every(t=>t.visualEvidence.length===0))
  assert.equal(associateVisual([task],[{...row,window_id:11}])[0].visualEvidence.length,0)
  const other={...task,segments:[{windowId:20,sessionId:'s',start:300,end:400}],apps:['Browser'],start:300,end:400}
  const second={...row,id:4,ts:350,window_id:20}
  const joined=associateVisual([task,other],[row,second]); assert.equal(joined.length,1); assert.equal(joined[0].activeMs,200); assert.deepEqual(joined[0].apps,['Code','Browser'])
  assert.equal(joined[0].visualSummaries.length,1); assert.deepEqual(joined[0].visualSummaries[0].evidenceIds,[3,4])
  assert.equal(associateVisual([task,{...other,projectPath:'C:/different'}],[row,second]).length,2)
  const recorded=svc.store.create({...sample,timestamp:123456,sessionId:'s'},'vision','hash')
  assert.equal(db.prepare('SELECT ts FROM lifelog_visual_observations WHERE id=?').get(recorded).ts,123456)
  db.close(); console.log('PASS vision authorization, scheduling, daily limit, blacklists, one call, DB and task association')
}
run().catch(e=>{console.error(e);process.exitCode=1})
