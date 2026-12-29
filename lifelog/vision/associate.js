'use strict'
const { unionMs } = require('../tasks')
const norm = s => String(s || '').trim().toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '')
function associateVisual(tasks, rows) {
  const result = tasks.map(t => ({ ...t, visualEvidence: [] }))
  for (const row of rows || []) {
    let data
    try { data = JSON.parse(row.result_json) } catch (_) { continue }
    // 截图由前台样本触发；该样本可能恰好是窗口的最后一次观测。
    // 终点只用于证据匹配，不增加活动时长；有多个匹配时仍保持未关联。
    const matches = result.filter(t => t.segments.some(s => String(s.windowId) === String(row.window_id) && (!row.session_id || s.sessionId === row.session_id) && row.ts >= s.start && row.ts <= s.end))
    if (matches.length !== 1) continue
    matches[0].visualEvidence.push({ id: row.id, ts: row.ts, source: 'visual_model', evidence: 'inferred', result: data.inferred || {}, mode: row.mode })
  }
  // An exact project path AND exact nontrivial inferred theme are required; weak visual text alone never joins tasks.
  const merged = []
  for (const task of result) {
    const theme = norm(task.visualEvidence[0]?.result?.theme)
    const target = task.projectPath && theme.length >= 6 ? merged.find(t => norm(t.projectPath) === norm(task.projectPath) && norm(t.visualEvidence[0]?.result?.theme) === theme) : null
    if (!target) { merged.push(task); continue }
    target.segments = [...target.segments, ...task.segments]
    target.start = Math.min(target.start, task.start); target.end = Math.max(target.end, task.end)
    target.activeMs = unionMs(target.segments)
    for (const k of ['apps', 'files']) target[k] = [...new Set([...target[k], ...task[k]])]
    for (const k of ['operations', 'pages', 'git', 'evidence', 'visualEvidence']) target[k] = [...target[k], ...task[k]]
  }
  for (const task of merged) {
    const summaries = new Map()
    for (const item of task.visualEvidence) {
      const theme = item.result?.theme || '', content = item.result?.content || ''
      const key = `${norm(theme)}\u0000${norm(content)}`
      if (!summaries.has(key)) summaries.set(key, { theme: theme || null, content: content || null, evidence: 'inferred', evidenceIds: [] })
      summaries.get(key).evidenceIds.push(item.id)
    }
    task.visualSummaries = [...summaries.values()]
  }
  return merged
}
module.exports = { associateVisual }
