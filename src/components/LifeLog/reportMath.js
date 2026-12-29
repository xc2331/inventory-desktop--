// 展示层只按明确项目及文件身份分组；不更改原任务和证据。
const normal = value => String(value || '').trim().replace(/\\/g, '/').toLowerCase()
const segments = task => (Array.isArray(task.segments) ? task.segments : []).filter(s => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
export function unionDuration(rows) {
  const sorted = rows.map(s => ({start:s.start, end:s.end})).sort((a,b)=>a.start-b.start || a.end-b.end)
  let end=-Infinity, total=0
  for (const s of sorted) { total+=Math.max(0,s.end-Math.max(end,s.start)); end=Math.max(end,s.end) }
  return total
}
export function groupDisplayTasks(tasks) {
  const result=[], groups=new Map()
  for (const task of tasks) {
    const theme=normal(task.theme), project=normal(task.projectPath), paths=(task.files || []).map(normal).filter(Boolean).sort()
    const identity=project && theme && theme!=='未归属活动' && segments(task).length ? `${project}\u0000${theme}\u0000${paths.join('|')}` : ''
    const group=identity && groups.get(identity)
    if (!group) { const entry={...task, displayMembers:[task]}; result.push(entry); if(identity) groups.set(identity,entry); continue }
    group.displayMembers.push(task)
    group.segments=group.displayMembers.flatMap(segments)
    group.activeMs=unionDuration(group.segments)
    group.apps=[...new Set(group.displayMembers.flatMap(x=>x.apps || []))]
  }
  return result
}
// 区间先去重再分类。未记录的日期保持缺失，不作为零工作时长。
export function dailyWork(stats, body) {
  const days=Array.isArray(stats.byDay)?stats.byDay:[], intervals=Array.isArray(stats.taskIntervals)?stats.taskIntervals:[]
  const lookup=new Map()
  for (const item of body.workItems || []) for (const id of item.taskIds || []) if (!lookup.has(id)) lookup.set(id,item)
  return days.map(day=>{
    const start=new Date(`${day.date}T00:00:00`).getTime(), end=new Date(new Date(start).getFullYear(),new Date(start).getMonth(),new Date(start).getDate()+1).getTime()
    const parts=[]
    for (const task of intervals) { const item=lookup.get(task.id); if (!item) continue; for(const s of task.segments || []) if(s.end>start&&s.start<end) parts.push({start:Math.max(start,s.start),end:Math.min(end,s.end),category:item.category || '其他',project:item.project || task.project || '未识别项目'}) }
    parts.sort((a,b)=>a.start-b.start || a.end-b.end)
    const categories={}, projects={}; let occupied=-Infinity
    for(const p of parts){const len=Math.max(0,p.end-Math.max(p.start,occupied)); occupied=Math.max(occupied,p.end);categories[p.category]=(categories[p.category]||0)+len;projects[p.project]=(projects[p.project]||0)+len}
    return {date:day.date, activeMs:day.activeMs, categories, projects, workMs:Object.values(categories).reduce((a,b)=>a+b,0), hasWorkData:parts.length>0}
  })
}

// Display tenths of a percent. Allocate rounding residue only for a complete partition.
export function projectShares(rows, total) {
  const sum = rows.reduce((n,row)=>n+row.activeMs,0)
  const overlap = sum > total
  const raw = rows.map(row=>total>0 ? row.activeMs*1000/total : 0)
  const units = raw.map(Math.round)
  if(total>0 && sum===total){
    const order=raw.map((v,i)=>({i,frac:v-Math.floor(v)})).sort((a,b)=>b.frac-a.frac)
    const left=1000-raw.reduce((s,v)=>s+Math.floor(v),0)
    order.forEach(({i},rank)=>{units[i]=Math.floor(raw[i])+Number(rank<left)})
  }
  return {overlap,values:units.map(n=>n/10)}
}

// Task IDs can be reassigned after edits. Only reuse matching snapshot intervals.
export function linkedWork(tasks, snapshot) {
  const index = new Map((snapshot?.stats?.taskIntervals || []).map(row=>[row.id,row]))
  const live = new Map(tasks.map(t=>[t.id,t]))
  const used = new Set()
  const linked = []
  for (const item of snapshot?.body?.workItems || []) {
    if(item.category==='娱乐') continue
    const parts=[]
    for(const id of item.taskIds || []) {
      const old=index.get(id), current=live.get(id)
      if(!old || !current || used.has(id) || (old.project||null)!==(current.project||null)) continue
      const intervals=segments(current)
      if(!intervals.length || intervals.length!==old.segments?.length ||
        intervals.some((s,i)=>s.start!==old.segments[i].start || s.end!==old.segments[i].end)) continue
      parts.push(...intervals)
      used.add(id)
    }
    if(parts.length)linked.push({...item,segments:parts,activeMs:unionDuration(parts)})
  }
  return [...linked,...groupDisplayTasks(tasks.filter(t=>!used.has(t.id)&&t.category!=='娱乐'&&(t.kind==='work_candidate'||t.visualEvidence?.length)))]
}
