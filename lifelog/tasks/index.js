'use strict'

// Conservative, read-only correlation. All identifiers and evidence remain local.
const GAP = 30 * 60 * 1000
const norm = (s) => String(s || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const name = (s) => norm(s).replace(/\s+/g, ' ')
const unique = (xs) => [...new Set(xs.filter(Boolean))]
function uniqueApps(xs) {
  const seen = new Set()
  return xs.filter(Boolean).filter((app) => {
    const key = name(app).replace(/\.exe$/, '').replace(/^vscode$/, 'visual studio code')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
function unionMs(intervals) {
  let end = -Infinity, sum = 0
  for (const p of intervals.slice().sort((a, b) => a.start - b.start || a.end - b.end)) {
    sum += Math.max(0, p.end - Math.max(p.start, end))
    end = Math.max(end, p.end)
  }
  return sum
}
function overlap(a, b) { return a.start < b.end && b.start < a.end }
function titleSimilarity(a, b) {
  a = name(a); b = name(b)
  if (a.length < 8 || b.length < 8) return false
  return a === b || (Math.min(a.length, b.length) >= 12 && (a.includes(b) || b.includes(a)))
}
function keyConflict(a, b) {
  return (a.projectPath && b.projectPath && norm(a.projectPath) !== norm(b.projectPath)) ||
    (a.project && b.project && name(a.project) !== name(b.project))
}
function matches(a, b) {
  if (keyConflict(a, b) || b.start - a.end > GAP) return false
  if (a.projectPath && b.projectPath && norm(a.projectPath) === norm(b.projectPath)) return true
  if (a.filePath && b.filePath && norm(a.filePath) === norm(b.filePath)) return true
  // Document names alone are weak; require continuity and matching title as a second signal.
  if (a.sessionId === b.sessionId && a.windowId && a.windowId === b.windowId &&
      name(a.app) === name(b.app) && a.documentName && b.documentName &&
      name(a.documentName).length >= 5 && name(a.documentName) === name(b.documentName) &&
      titleSimilarity(a.title, b.title)) return true
  return false
}
function aggregateTasks({ pieces = [], files = [], sites = [] } = {}) {
  const groups = []
  // Assign each overlapping instant once, even when source sessions overlap.
  let allocated = []
  const ordered = pieces.slice().filter(p => p.end > p.start).sort((a,b) => a.start-b.start || a.end-b.end || (a.id || 0)-(b.id || 0))
  for (const p of ordered) {
    let segments = [{start:p.start, end:p.end}]
    for (const x of allocated) segments = segments.flatMap(s => !overlap(s,x) ? [s] : [
      ...(s.start < x.start ? [{start:s.start,end:x.start}] : []),
      ...(s.end > x.end ? [{start:x.end,end:s.end}] : [])
    ])
    for (const segment of segments) {
      const item = {...p, ...segment}
      let group = groups.find(g => g.parts.some(q => matches(q, item)))
      if (!group) { group = { parts: [] }; groups.push(group) }
      group.parts.push(item)
      allocated.push(segment)
    }
  }
  return groups.map((g, index) => {
    const parts = g.parts
    const start = Math.min(...parts.map(p => p.start)), end = Math.max(...parts.map(p => p.end))
    const linkedFiles = files.filter(f => f.user_likely !== 0 && parts.some(p =>
      f.session_id === p.sessionId && f.ts >= p.start && f.ts < p.end &&
      (!f.window_id || !p.windowId || f.window_id === p.windowId) &&
      (!f.project_root || !p.projectPath || norm(f.project_root) === norm(p.projectPath)) &&
      (!f.project_name || !p.project || name(f.project_name) === name(p.project))))
    const linkedSites = sites.filter(s => !s.private && s.status === 'ok' && parts.some(p =>
      s.hwnd && p.windowId && String(s.hwnd) === String(p.windowId) && s.ts >= p.start && s.ts < p.end))
    const operations = []
    for (const f of linkedFiles) {
      const key = `${norm(f.file_path)}|${f.action}`
      const previous = operations.find(o => o.key === key && f.ts - o.lastAt <= 30000)
      if (previous) { previous.lastAt = f.ts; previous.count += Number(f.event_count) || 1; previous.evidenceIds.push(f.id) }
      else operations.push({key, action:f.action, file:f.file_path, firstAt:f.ts, lastAt:f.ts, count:Number(f.event_count)||1, evidenceIds:[f.id]})
    }
    const project = parts.find(p => p.project)?.project || linkedFiles.find(f => f.project_name)?.project_name || null
    const doc = parts.find(p => p.documentName)?.documentName
    const known = Boolean(project || parts.some(p => p.filePath) || linkedFiles.some(f => f.user_likely === 1) || parts.length > 1)
    const workCandidate = Boolean(parts.some(p => p.projectPath || p.filePath) || linkedFiles.some(f => f.user_likely === 1))
    const evidence = []
    const add = (source, id) => { if (id != null && !evidence.some(e => e.source === source && e.id === id)) evidence.push({source,id}) }
    for (const p of parts) { add('window',p.id); add('context',p.contextId) }
    for (const f of linkedFiles) add('file',f.id)
    for (const s of linkedSites) add('browser',s.id)
    return {
      id: `task-${index+1}`, status:known ? 'associated' : 'unassigned',
      kind: workCandidate ? 'work_candidate' : 'activity',
      workConfidence: workCandidate ? 'low' : 'unknown',
      windowConfidence: parts.some(p => !['high', 'medium', 'low'].includes(p.quality)) ? 'unknown' : parts.some(p => p.quality === 'low') ? 'low' : parts.some(p => p.quality === 'medium') ? 'medium' : 'high',
      segments: parts.map(p => ({ start:p.start, end:p.end, app:p.app, windowId:p.windowId, sessionId:p.sessionId, windowEventId:p.id, contextEventId:p.contextId || null })),
      theme: doc || (linkedFiles[0]?.file_name) || project || '未归属活动', project,
      projectPath: parts.find(p => p.projectPath)?.projectPath || linkedFiles.find(f => f.project_root)?.project_root || null,
      apps:uniqueApps([...parts.map(p=>p.app), ...linkedFiles.map(f=>f.app)]),
      operations:[...unique(parts.map(p=>p.title)).map(title=>({action:'foreground', title})), ...operations.map(({key,...o})=>o)],
      files:unique([...parts.map(p=>p.filePath), ...linkedFiles.map(f=>f.file_path)]),
      pages:linkedSites.map(s=>({title:s.page_title || null,url:s.url || null,domain:s.domain || null})),
      git:linkedFiles.filter(f=>f.git_branch || f.git_dirty != null).map(f=>({branch:f.git_branch,dirty:f.git_dirty == null ? null : Boolean(f.git_dirty),evidenceId:f.id})),
      start,end,activeMs:unionMs(parts),evidence, confidence:workCandidate ? 'low' : 'unknown', attributionConfidence:known ? (parts.length > 1 || linkedFiles.length ? 'medium' : 'low') : 'unknown', attribution:'inferred'
    }
  })
}
module.exports = { aggregateTasks, unionMs }
