'use strict'

// Evidence is opt-in for external summaries. Images, complete URLs and absolute
// paths never leave this process; task IDs are resolved back to local evidence.
const path = require('path')
const { unionMs } = require('../lifelog/tasks')
const DEFAULT_CATEGORIES = ['科研', '学习', '开发', '文档制作', '沟通', '娱乐', '其他']
const list = x => Array.isArray(x) ? x : []
const clean = (x, max = 180) => String(x || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/(?:https?|ftp|file):\/\/\S+/gi, '[网址]')
  .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/[^\s]*/gi, '[网址]')
  .replace(/[A-Z]:[\\/][^\s"<>|]+/gi, '[路径]').replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[邮箱]')
  .replace(/\\\\[^\s\\/]+[\\/][^\s]+/g, '[路径]').replace(/(?:^|\s)\/(?:[^\s/]+\/)+[^\s]*/g, ' [路径]')
  .replace(/(?:sk-[A-Za-z0-9_-]{12,}|(?:api[_-]?key|token|password)\s*[:=]\s*\S+)/gi, '[敏感信息]').replace(/\s+/g, ' ').trim().slice(0, max)
const uniq = xs => [...new Set(xs.filter(Boolean))]
const basename = p => clean(path.win32.basename(String(p || '').replace(/\//g, '\\')), 80)

function categories(custom) {
  return uniq([...DEFAULT_CATEGORIES, ...list(custom).map(x => clean(x, 24))]).slice(0, 20)
}
function trend(report) {
  const days = list(report.byDay).filter(d => Number.isFinite(Number(d.activeMs)))
  if (days.length < 2) return null
  const split = Math.floor(days.length / 2), first = days.slice(0, split), second = days.slice(split)
  const avg = a => Math.round(a.reduce((n, d) => n + Number(d.activeMs || 0), 0) / a.length)
  return { firstDays:first.length, secondDays:second.length, firstAverageMs:avg(first), secondAverageMs:avg(second), scope:'period_daily_average' }
}
function buildWorkEvidence(report, options = {}) {
  const tasks = list(report.tasks).filter(t => t && t.id && Number(t.activeMs) >= 0).slice().sort((a,b) => b.activeMs-a.activeMs)
  const prepared = [], originals = new Map(), seen = new Set()
  const maxChars = Math.max(2000, Math.min(24000, Number(options.maxEvidenceChars) || 14000))
  for (const task of tasks.slice(0, 60)) {
    const id = clean(task.id, 40)
    if (!id || seen.has(id)) continue
    const item = {
      id, theme:clean(task.theme, 100), project:clean(task.project, 80), apps:uniq(list(task.apps).map(x=>clean(x, 60))).slice(0, 8),
      ...(task.source==='manual'?{manualContent:clean(task.content,350),manualNotes:clean(task.notes,350),recordType:'manual'}:{}),
      files:uniq(list(task.files).map(basename)).slice(0, 8),
      titles:uniq(list(task.operations).filter(o=>o.action==='foreground').map(o=>clean(o.title, 120))).slice(0, 4),
      operations:uniq(list(task.operations).map(o=>clean(o.action, 24))).slice(0, 6),
      pages:uniq(list(task.pages).map(p=>clean(p.title || p.domain, 100))).slice(0, 4),
      git:list(task.git).slice(0, 3).map(g=>({branch:clean(g.branch, 60), dirty:g.dirty === null ? null : !!g.dirty})),
      visual:list(task.visualEvidence).slice(0, 3).map(v=>({theme:clean(v.result?.theme,100),content:clean(v.result?.content,180),project:clean(v.result?.project,80),document:clean(v.result?.document,80),action:clean(v.result?.action,80),progress:clean(v.result?.progress,100),evidence:'inferred'})),
      sources:uniq([...list(task.evidence).map(e=>clean(e.source, 30)), ...list(task.visualEvidence).map(()=> 'visual_model')]),
      activeMs:Number(task.activeMs)||0
    }
    if (JSON.stringify([...prepared, item]).length > maxChars) break
    prepared.push(item); originals.set(id, task); seen.add(id)
  }
  return { tasks:prepared, originals, categories:categories(options.workCategories), truncated:prepared.length < tasks.length, timeTrend:trend(report) }
}
function completionRisk(s) { return /完成|交付|已提交|已发布|修复成功|解决了|已解决|搞定|研究结论|\b(completed|delivered|fixed|finished|shipped|resolved|done)\b/i.test(String(s || '')) }
function strongConflict(tasks) {
  const paths=uniq(tasks.map(t=>String(t.projectPath || '').trim().replace(/\\/g,'/').toLowerCase()))
  return paths.length > 1
}
function canMerge(tasks) {
  if (tasks.length < 2) return true
  if (strongConflict(tasks)) return false
  const paths = tasks.map(t=>String(t.projectPath || '').trim().replace(/\\/g,'/').toLowerCase())
  if (paths.every(Boolean) && uniq(paths).length === 1) return true
  const files = tasks.map(t=>new Set(list(t.files).map(f=>String(f).replace(/\\/g,'/').trim().toLowerCase()).filter(Boolean)))
  if ([...files[0]].some(f=>files.every(set=>set.has(f)))) return true
  const projects=tasks.map(t=>String(t.project || '').trim().toLowerCase())
  return projects.every(x=>x.length >= 4 && !/未识别|unknown/.test(x)) && uniq(projects).length === 1
}
function allocateIntervals(segments, occupied) {
  let pieces=segments.map(s=>({start:s.start,end:s.end}))
  for (const cut of occupied) pieces=pieces.flatMap(s=>cut.end<=s.start || cut.start>=s.end ? [s] : [
    ...(s.start<cut.start ? [{start:s.start,end:cut.start}] : []),
    ...(s.end>cut.end ? [{start:cut.end,end:s.end}] : [])
  ])
  occupied.push(...pieces)
  return unionMs(pieces)
}
function buildStructuredNarrative(parsed, evidence) {
  if (!parsed || !Array.isArray(parsed.workItems)) return null
  const used = new Set(), items = [], issues = [], occupied = []
  for (const proposed of parsed.workItems.slice(0, 40)) {
    const ids = uniq(list(proposed.taskIds).map(x=>clean(x,40)))
    const unknown = ids.filter(id => !evidence.originals.has(id) || used.has(id))
    if (unknown.length) issues.push('模型引用了不存在或重复的任务')
    const valid = ids.filter(id => evidence.originals.has(id) && !used.has(id))
    if (!valid.length) { issues.push('模型条目没有可核验的任务证据'); continue }
    const groups = canMerge(valid.map(id=>evidence.originals.get(id))) ? [valid] : valid.map(id=>[id])
    if (groups.length > 1) issues.push('模型归并缺少一致项目或文件证据，已拆分')
    for (const group of groups) {
      const tasks = group.map(id=>evidence.originals.get(id)); group.forEach(id=>used.add(id))
      const refs = [], refKeys = new Set()
      for (const t of tasks) {
        for (const e of [...list(t.evidence), ...list(t.visualEvidence).map(v=>({source:'visual_model',id:v.id}))]) {
          const key = `${e.source}:${e.id}`
          if (e.source && e.id != null && !refKeys.has(key)) { refs.push({source:e.source,id:e.id}); refKeys.add(key) }
        }
      }
      const completionConfirmed = tasks.every(t => list(t.evidence).some(e => e.source === 'user_confirmed_completion' && e.id != null))
      const segments = tasks.flatMap(t=>list(t.segments)).filter(s=>Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.end>s.start)
      const duration = allocateIntervals(segments, occupied)
      if (duration < unionMs(segments)) issues.push('重叠时段已去重')
      if (!segments.length && tasks.some(t=>Number(t.activeMs)>0)) issues.push('缺少原始时间片段，无法核验该项时长')
      if (!refs.length) issues.push('部分活动缺少可追溯的证据引用')
      const category = evidence.categories.includes(proposed.category) ? proposed.category : '其他'
      if (category !== proposed.category) issues.push('模型分类不在允许列表，已归入其他')
      let theme=clean(proposed.theme,100), content=clean(proposed.content,350), progress=clean(proposed.progress,200)
      const completionAuthorized = completionConfirmed && proposed.progressStatus === 'completed'
      const unsupportedCompletion = !completionAuthorized && ([theme,content,progress].some(completionRisk) || proposed.progressStatus === 'completed')
      if (completionConfirmed && proposed.progressStatus === 'completed') {
        if (completionRisk(theme)) theme='工作主题待确认'
        if (completionRisk(content)) content='具体工作内容待核实'
        progress='用户已确认完成'
      }
      if (unsupportedCompletion) {
        issues.push('缺少可确认完成的证据，成果表述需人工核实')
        if (completionRisk(theme)) theme='工作主题待确认'
        if (completionRisk(content)) content='具体内容待核实'
        progress='是否完成未知'
      }
      if (groups.length > 1) { theme=clean(tasks[0].theme,100) || '工作主题待确认';content='活动内容需核实';progress='进展未知' }
      items.push({ theme:theme || clean(tasks[0].theme,100) || '工作主题待确认', category, content:content || '具体内容未知', progress:progress || '进展未知',
        progressStatus: unsupportedCompletion ? 'unknown' : completionConfirmed && proposed.progressStatus === 'completed' ? 'completed' : ['ongoing','inferred','unknown'].includes(proposed.progressStatus) ? proposed.progressStatus : 'unknown',
        project:uniq(tasks.map(t=>clean(t.project,80))).join(' / ') || null,
        apps:uniq(tasks.flatMap(t=>list(t.apps)).map(x=>clean(x,60))),
        files:uniq(tasks.flatMap(t=>[...list(t.files).map(basename), ...(/\.(?:pdf|pptx?|docx?|xlsx?|md|tex|py|js|jsx|ts|tsx)$/i.test(String(t.theme || '').trim()) ? [basename(t.theme)] : [])])),
        pages:tasks.flatMap(t=>list(t.pages)).slice(0,12).map(p=>({title:clean(p.title,120),domain:clean(p.domain,100)})),
        visualEvidence:tasks.flatMap(t=>list(t.visualEvidence)).slice(0,12).map(v=>({id:v.id,source:'visual_model',result:{theme:clean(v.result?.theme,100),content:clean(v.result?.content,180)}})),
        observedOperations:tasks.flatMap(t=>list(t.operations)).filter(o=>['create','change','delete','add','unlink'].includes(o.action)).slice(0,20).map(o=>({action:o.action,file:basename(o.file),evidenceIds:list(o.evidenceIds),evidence:'observed'})),
        git:tasks.flatMap(t=>list(t.git)).slice(0,10).map(g=>({branch:clean(g.branch,60),dirty:g.dirty == null ? null : !!g.dirty,evidenceId:g.evidenceId ?? null,evidence:'observed'})),
        activeMs:duration, taskIds:group, evidenceRefs:refs, evidence:completionConfirmed && proposed.progressStatus === 'completed' ? 'user_confirmed' : 'inferred', needsReview:true })
    }
  }
  if (!items.length) return null
  // All work claims are model interpretations; evidence supports observation, not completion.
  const headlineRisk = completionRisk(parsed.headline)
  if (headlineRisk) issues.push('总结含未证实的完成表述')
  const headline = headlineRisk ? '工作内容待核实' : clean(parsed.headline,200) || '工作内容归纳（待核实）'
  const distribution = clean(parsed.timeDistribution,300)
  if (completionRisk(distribution)) issues.push('时间分布含未证实的完成表述')
  const unassignedTaskIds = evidence.tasks.map(t=>t.id).filter(id=>!used.has(id))
  return { headline, mainWork:items.map(i=>({text:`${i.theme}：${i.content}`,evidence:'inferred'})), projects:[],
    timeDistribution:completionRisk(distribution) ? '时间分布待核实' : distribution, uncertainties:uniq([...(list(parsed.uncertainties).map(x=>clean(x,180))), '工作主题和进展为模型推断，需人工核实']), suggestions:[],
    workItems:items, unassignedTaskIds, timeTrend:evidence.timeTrend, evidenceTruncated:evidence.truncated, validationIssues:uniq(issues) }
}
module.exports = { DEFAULT_CATEGORIES, buildWorkEvidence, buildStructuredNarrative, categories, trend }
