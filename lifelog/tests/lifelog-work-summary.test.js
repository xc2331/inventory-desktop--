'use strict'
const assert = require('assert')
const Database = require('better-sqlite3')
const { LifeLogSummaryService } = require('../../electron/lifelog-summary-service')
const { buildWorkEvidence, buildStructuredNarrative } = require('../../electron/lifelog-work-evidence')
const { buildSummaryPrompt } = require('../../electron/lifelog-ai-summary')

const task = (id, start, end, project, extra = {}) => ({ id, theme:project, project, projectPath:`C:/projects/${project}`,
  activeMs:end-start, segments:[{start,end,windowId:id}], apps:['VS Code'], files:[`C:/projects/${project}/main.js`],
  operations:[{action:'foreground',title:`${project} C:\\Users\\private\\secret.js`},{action:'change',file:`C:/projects/${project}/main.js`,evidenceIds:[1]}],
  pages:[], git:[{branch:'main',dirty:true,evidenceId:1}], evidence:[{source:'window',id:`w-${id}`},{source:'file',id:1}], visualEvidence:[], ...extra })
const t1=task('task-1',1000,6000,'ProjectAlpha',{visualEvidence:[{id:7,result:{theme:'研究筛选功能',content:'检查列表过滤',document:'main.js'}}]})
const t2=task('task-2',5000,11000,'ProjectAlpha',{apps:['Edge'],pages:[{title:'筛选文档',url:'https://example.com/private?token=secret'}],evidence:[{source:'browser',id:2}]})
const t3=task('task-3',9000,15000,'ResearchBeta',{apps:['PDF'],files:['C:/papers/paper.pdf']})
const t4=task('task-4',15000,20000,'SlidesGamma',{apps:['PowerPoint'],files:['C:/slides/report.pptx']})
const report={kind:'month',label:'2026-12',range:{from:1000,to:25000},totals:{sessionMs:24000,activeMs:19000,unobservedMs:0},sessions:[],apps:[],projects:[],categories:[],sites:{rows:[]},files:{byProject:[]},timeline:[],
  tasks:[t1,t2,t3,t4],byDay:[{date:'2026-12-01',activeMs:1000},{date:'2026-12-02',activeMs:2000},{date:'2026-12-03',activeMs:3000},{date:'2026-12-04',activeMs:4000}],warnings:[]}
const reply={headline:'归纳研究与项目工作',workItems:[
  {theme:'筛选功能',category:'开发',content:'检查筛选逻辑和文档',progress:'已完成并交付',progressStatus:'completed',taskIds:['task-1','task-2']},
  {theme:'论文阅读',category:'科研',content:'阅读论文',progress:'不确定',progressStatus:'inferred',taskIds:['task-3']},
  {theme:'项目汇报',category:'文档制作',content:'整理演示文稿',progress:'不确定',progressStatus:'unknown',taskIds:['task-4']}
],timeDistribution:'活动分布不均',uncertainties:['完成状态未知']}
async function run() {
  const input=buildWorkEvidence(report,{workCategories:['写作']})
  assert(input.categories.includes('写作'))
  const full=buildSummaryPrompt(report,{includeWorkEvidence:true,workCategories:['写作']})
  assert(full.user.includes('研究筛选功能')); assert(full.user.includes('筛选文档'))
  assert(!full.user.includes('C:/projects')); assert(!full.user.includes('https://example.com')); assert(!full.user.includes('C:\\Users\\private'))
  assert(full.user.length < 20000)
  assert(!buildSummaryPrompt(report).user.includes('研究筛选功能'))
  const proposed=buildStructuredNarrative(reply,input)
  assert.equal(proposed.workItems.length,3)
  assert.equal(proposed.workItems[0].activeMs,10000)
  assert.equal(proposed.workItems[0].progressStatus,'unknown')
  assert(!proposed.workItems[0].progress.includes('已完成'))
  assert.equal(proposed.workItems[1].activeMs,4000)
  assert(proposed.workItems[0].evidenceRefs.some(e=>e.source==='visual_model'&&e.id===7))
  assert(proposed.workItems[0].observedOperations.some(e=>e.action==='change'))
  assert.equal(proposed.timeTrend.firstAverageMs,1500); assert.equal(proposed.timeTrend.secondAverageMs,3500)
  const conflict=buildStructuredNarrative({workItems:[{theme:'混合',category:'科研',taskIds:['task-1','task-3']}]},input)
  assert.equal(conflict.workItems.length,2); assert(conflict.validationIssues.length)
  const verifiedTask={...t1,evidence:[...t1.evidence,{source:'user_confirmed_completion',id:99}]}
  const verifiedEvidence=buildWorkEvidence({...report,tasks:[verifiedTask]})
  const verified=buildStructuredNarrative({workItems:[{theme:'筛选功能',category:'开发',content:'检查过滤逻辑',progress:'已发布',progressStatus:'completed',taskIds:['task-1']}]},verifiedEvidence)
  assert.equal(verified.workItems[0].progressStatus,'completed');assert.equal(verified.workItems[0].progress,'用户已确认完成')
  const unknown=buildStructuredNarrative({workItems:[{theme:'混合',category:'科研',taskIds:['task-1','nonexistent']}]},input)
  assert.equal(unknown.workItems[0].taskIds.length,1); assert(unknown.validationIssues.length)
  const db=new Database(':memory:'); const svc=new LifeLogSummaryService({getDb:()=>db,now:()=>30000})
  let calls=0
  const chat=async()=>{calls++;await new Promise(r=>setTimeout(r,20));return {ok:true,text:JSON.stringify(reply),model:'mock'}}
  const opts={includeWorkEvidence:true,retries:0,retryDelayMs:0,workCategories:['写作']}
  const [a,b]=await Promise.all([svc.generate({report,options:opts,chat}),svc.generate({report,options:opts,chat})])
  assert.equal(a.draft.stats.byDay.length,4)
  assert.equal(a.draft.stats.taskIntervals.length,4)
  assert.deepEqual(a.draft.stats.taskIntervals[0].segments,[{start:1000,end:6000}])
  assert(!JSON.stringify(a.draft.stats.taskIntervals).includes('C:/projects'))
  assert(a.ok,a.error);assert(b.ok,b.error);assert.equal(calls,1);assert(a.draft.needsReview);assert(a.bodyText.includes('筛选功能'))
  const reopened=new LifeLogSummaryService({getDb:()=>db,now:()=>30000})
  assert(reopened.getDraft(a.draftId).ok,'draft should survive service restart')
  const rows=a.draft.summary.mainWork
  const edited=svc.edit(a.draftId,{summary:{mainWork:[rows[1]]}})
  assert.equal(reopened.getDraft(a.draftId).draft.edited,true,'edits should persist across instances')
  assert(edited.ok);assert.deepEqual(edited.draft.summary.workItems[0].taskIds,['task-3'])
  assert(edited.draft.summary.unassignedTaskIds.includes('task-1'))
  const saved=svc.confirm(a.draftId);assert(saved.ok)
  const stored=svc.get(saved.saved.id).row
  assert.equal(stored.body.workItems[0].category,'科研');assert(stored.bodyText.includes('已确认归档'));assert(!stored.bodyText.includes('仅草稿'))
  const forked=svc.forkFromHistory(saved.saved.id);assert(forked.ok);assert.equal(forked.draft.stats.activeMs,stored.stats.activeMs)
  const forkEdit=svc.edit(forked.draftId,{summary:{workItems:[{taskIds:['task-3'],theme:'人工修改主题',category:'学习'}]}})
  assert(forkEdit.ok);assert.equal(forkEdit.draft.summary.workItems[0].category,'学习');assert.equal(svc.get(saved.saved.id).row.body.workItems[0].category,'科研')
  const human=svc.edit(b.draftId,{summary:{workItems:[{taskIds:['task-1','task-2'],progressStatus:'completed',confirmCompleted:true,activeMs:999999,evidenceRefs:[{source:'invented',id:1}]}]}})
  assert(human.ok); assert.equal(human.draft.summary.workItems[0].progressStatus,'completed');assert.equal(human.draft.summary.workItems[0].activeMs,10000)
  assert(human.draft.summary.workItems[0].evidenceRefs.some(e=>e.source==='user_confirmation'));assert(!human.draft.summary.workItems[0].evidenceRefs.some(e=>e.source==='invented'))
  const regen=await svc.regenerate(b.draftId,{options:opts,chat});assert(regen.ok);assert.equal(calls,2)
  const saved2=svc.confirm(regen.draftId);assert.equal(saved2.saved.version,2)
  assert.equal(svc.history({periodType:'month'}).rows.length,2)
  const legacy=await svc.generate({report:{...report,kind:'day',label:'legacy-day'},options:{retries:0},chat:async()=>({ok:true,text:JSON.stringify({headline:'旧版报告',mainWork:[{text:'阅读资料',evidence:'inferred'}]})})})
  assert(legacy.ok);const legacySaved=svc.confirm(legacy.draftId);const legacyFork=svc.forkFromHistory(legacySaved.saved.id)
  const legacyEdit=svc.edit(legacyFork.draftId,{summary:{workItems:[{manualId:'legacy-0',theme:'阅读资料',content:'梳理内容',category:'学习',progressStatus:'completed',confirmCompleted:true}]}})
  assert(legacyEdit.ok);assert.equal(legacyEdit.draft.summary.workItems[0].category,'学习');assert.equal(legacyEdit.draft.summary.workItems[0].progressStatus,'completed');assert.equal(legacyEdit.draft.summary.workItems[0].activeMs,null)
  for (const kind of ['day','week','month']) {
    const p=buildSummaryPrompt({...report,kind},{includeWorkEvidence:true})
    assert(p.system.includes(kind==='week'?'项目进展':kind==='month'?'阶段活动':'具体工作'))
    const period=await svc.generate({report:{...report,kind,label:`fixture-${kind}`},options:opts,chat})
    assert(period.ok,period.error); assert.equal(period.draft.kind,kind); assert(period.bodyText.includes('筛选功能'))
    if (kind==='month') assert(period.bodyText.includes('有记录日期'))
  }
  db.close(); console.log('PASS work evidence, privacy, classification, deduplication, time, citations, review, editing, archive, regeneration and period prompts')
}
run().catch(e=>{console.error(e);process.exitCode=1})
