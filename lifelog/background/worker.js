'use strict'
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { VisionService } = require('../vision')
const { AnalysisExecutor } = require('./analysis-executor')
const { requestControl, pipeNameForDataDir } = require('./control-client')
const { settingsOf } = require('./report-schedule')
const { LifeLogSummaryService } = require('../../electron/lifelog-summary-service')
const { chatCompletion } = require('../../electron/ai-service')

function transform(mode, input) {
  const child = spawnSync(path.join(path.dirname(process.execPath),'lifelog-service.exe'),[mode],
    {input,windowsHide:true,timeout:5000,maxBuffer:8388608})
  if (child.status !== 0 || !child.stdout.length) throw Error('Cache unavailable')
  return child.stdout
}

async function processOne(db, profile, idleSince, manual = false, options = {}) {
  if(manual){
    const at=(options.now||Date.now)()
    const ready=db.prepare("SELECT 1 FROM lifelog_analysis_jobs WHERE kind='visual' AND ((status='pending' AND available_at<=?) OR (status='running' AND lease_until<=?)) LIMIT 1").get(at,at)
    if(!ready)return false
  }
  const getSettings = () => JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'))
  const service = new VisionService({ getDb: () => db, getSettings })
  const auto=settingsOf(getSettings())
  const status = options.status || (() => requestControl({ pipeName: pipeNameForDataDir(path.dirname(db.name)), command: 'status', timeoutMs: 600 }))
  const executor = new AnalysisExecutor({
    getDb: () => db,
    now: options.now || Date.now,
    reportKinds: !manual&&auto.authorized?Object.keys(auto.schedule).filter(kind=>auto.schedule[kind].enabled):[],
    idleMs: manual ? 0 : 300000,
    handlers: {
      async report(payload, context) {
        const summary=new LifeLogSummaryService({getDb:()=>db,now:options.now})
        db.exec('CREATE TABLE IF NOT EXISTS lifelog_auto_report_history(period_key TEXT PRIMARY KEY,generated_at INTEGER NOT NULL,draft_id TEXT NOT NULL)')
        const periodKey=db.prepare('SELECT dedupe_key FROM lifelog_analysis_jobs WHERE id=?').get(context.jobId)?.dedupe_key
        if(!periodKey)throw Error('missing report task')
        const settings=getSettings(), cfg=settingsOf(settings)
        const valid=()=>{const current=settingsOf(getSettings());return !context.signal.aborted&&current.authorized&&current.signature===cfg.signature&&current.schedule[payload.kind]?.enabled}
        if(!valid())throw Object.assign(Error('authorization unavailable'),{code:'LIFELOG_AUTH'})
        const endpoint=new URL(cfg.provider.baseUrl)
        if(!['http:','https:'].includes(endpoint.protocol)||endpoint.username||endpoint.password)throw Error('invalid service address')
        const report=summary.buildReport({kind:payload.kind,anchor:payload.anchor})
        const exists=()=>{
          summary._syncDrafts()
          return [...summary._drafts.values()].some(x=>x.draft.kind===payload.kind&&x.draft.range?.from===report.range.from)
            ||summary.store.list({periodType:payload.kind,periodLabel:report.label,limit:1}).length>0
        }
        if(exists()){
          const existing=[...summary._drafts.values()].find(x=>x.metadata?.automaticPeriodKey===periodKey)
          if(existing)db.prepare('INSERT OR IGNORE INTO lifelog_auto_report_history VALUES(?,?,?)').run(periodKey,existing.createdAt,existing.draftId)
          return
        }
        if(!(report.totals.sessionMs>0||report.totals.manualActiveMs>0))return
        const response=await summary.generate({report,settings,provider:{...cfg.provider,disallowRedirects:true,allowEmptyKey:true},options:{includeWorkEvidence:true,retries:0},draftMetadata:{automaticPeriodKey:periodKey},guardSave:()=>valid()&&!exists(),
          chat:async args=>{
            const state=await status()
            if(!valid()||!state.analyzing)throw Error('analysis interrupted')
            return chatCompletion({...args,signal:context.signal})
          }})
        if(!response.ok&&!response.skipped)throw Object.assign(Error('network or model failure'),{code:'LIFELOG_MODEL'})
        if(response.ok)db.prepare('INSERT OR IGNORE INTO lifelog_auto_report_history VALUES(?,?,?)').run(periodKey,(options.now||Date.now)(),response.draftId)
      },
      async visual(id, context) {
        const row = db.prepare("SELECT c.*,v.app,v.window_id,v.status FROM lifelog_capture_cache c JOIN lifelog_visual_observations v USING(id) WHERE c.id=?").get(id)
        if (!row || row.status !== 'pending') return
        const cfg = service.config()
        const valid = () => {
          const current = service.config()
          return !context.signal.aborted && row.expires > Date.now() && current.enabled && service.authorized(current)
            && getSettings().lifelogVision.authorizationFingerprint === row.auth
            && !current.blacklist.some(x => row.app.toLowerCase().includes(x.toLowerCase()))
            && (current.mode === 'vision' || current.ocrEnabled)
        }
        if (!valid()) throw Error('Authorization changed')
        const decoded = transform('--decode',row.image)
        const steps = context.checkpointValue || {}
        let step = 0
        const started = Date.now()
        const request = async (provider,messages) => {
          const index = step++
          const state = await status()
          if (!valid() || !(manual ? ['active','idle'].includes(state.state) : state.analyzing)) throw Error('Suspended')
          if (steps[index]) return transform('--decode',Buffer.from(steps[index],'base64')).toString()
          service.store.countCall(id)
          const response = await service.chat({provider,messages,temperature:0.1,timeoutMs:30000,signal:context.signal})
          if (!response.ok || !valid()) throw Error('Analysis unavailable')
          const intermediate = cfg.mode === 'combined' ? 2 : cfg.mode === 'ocr_text' ? 1 : 0
          if (index < intermediate && response.text) {
            const encrypted = transform('--checkpoint',Buffer.from(response.text.slice(0,12000)))
            const next = {...steps,[index]:encrypted.toString('base64')}
            if (JSON.stringify(next).length < 64000) {
              Object.assign(steps,next)
              await context.checkpoint(steps)
            }
          }
          return response.text
        }
        try {
          const inferred = await service.recognize(decoded,cfg,request,valid)
          db.transaction(() => {
            if (!valid()) throw Error('Authorization changed')
            const result = {inferred,observed:{app:row.app,windowId:row.window_id},mode:cfg.mode}
            db.prepare("UPDATE lifelog_visual_observations SET mode=?,status='complete',result_json=?,finished_at=?,duration_ms=? WHERE id=? AND status='pending'")
              .run(cfg.mode,JSON.stringify(result),Date.now(),Date.now()-started,id)
            db.prepare('DELETE FROM lifelog_capture_cache WHERE id=?').run(id)
            db.prepare('UPDATE lifelog_analysis_jobs SET checkpoint_json=NULL WHERE id=?').run(context.jobId)
          }).immediate()
        } finally { decoded.fill(0) }
      }
    }
  })
  try {
    executor.scheduler.singleShot = true
    executor.setState('idle',idleSince)
    return await executor.scheduler.pump()
  } finally { executor.stop() }
}
module.exports = { processOne }
if (require.main === module) {
  const [file,profile,since] = process.argv.slice(2)
  const db = new (require('better-sqlite3'))(file,{fileMustExist:true,timeout:500})
  processOne(db,profile,Number(since)).catch(()=>{process.exitCode=1}).finally(()=>db.close())
}
