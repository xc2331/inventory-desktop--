'use strict'
const {unionMs}=require('../tasks')
function subtract(parts,masks){let out=parts.map(p=>({...p}));for(const m of masks){const next=[];for(const p of out){if(m.end<=p.start||m.start>=p.end)next.push(p);else{if(m.start>p.start)next.push({...p,end:m.start});if(m.end<p.end)next.push({...p,start:m.end})}}out=next}return out}
function applyManual(report,rows,from,to){
 const tasks=report.tasks.map(t=>({...t,segments:(t.segments||[]).map(s=>({...s}))}))
 const computer=tasks.flatMap(t=>t.segments)
 const selected=[],masks=[]
 for(const r of rows){
  const start=Math.max(from,r.start_at),end=Math.min(to,r.end_at);if(end<=start)continue
  let pieces=subtract([{start,end}],masks)
  if(r.overlap_policy==='exclude-manual')pieces=subtract(pieces,computer)

  selected.push({r,pieces});masks.push(...pieces)
 }
 const priority=selected.filter(x=>x.r.overlap_policy==='exclude-computer').flatMap(x=>x.pieces)
 for(const task of tasks){task.segments=subtract(task.segments,priority);task.activeMs=unionMs(task.segments)}
 for(const {r,pieces} of selected)tasks.push({id:`manual-${r.id}`,status:'associated',kind:'work_candidate',theme:r.title,project:r.project||null,category:r.category||'其他',content:r.content,notes:r.notes,apps:[],files:[],pages:[],git:[],operations:[{action:'manual',title:r.title}],segments:pieces,activeMs:unionMs(pieces),start:r.start_at,end:r.end_at,confidence:'high',attribution:'observed',evidence:[{source:'manual',id:r.id}],source:'manual'})
 const manualPieces=selected.flatMap(x=>x.pieces)
 const combined=unionMs([...tasks.flatMap(t=>t.segments)])
 const projectParts=new Map()
 for(const task of tasks){const name=task.project||'(未识别项目)';if(!projectParts.has(name))projectParts.set(name,[]);projectParts.get(name).push(...task.segments)}
 const projects=[...(report.projects||[])].map(p=>({...p,activeMs:projectParts.has(p.project)?unionMs(projectParts.get(p.project)):0}))
 for(const [name,parts] of projectParts)if(!projects.some(p=>p.project===name))projects.push({project:name,activeMs:unionMs(parts),evidence:'observed'})
 projects.sort((a,b)=>b.activeMs-a.activeMs)
 const timeline=subtract(report.timeline||[],manualPieces)
 for(const {r,pieces} of selected)for(const p of pieces)timeline.push({...p,kind:'manual',observedMs:p.end-p.start,gapMs:0,evidence:'observed',confidence:'high',label:r.title,actualMs:r.end_at-r.start_at,source:'manual'})
 timeline.sort((a,b)=>a.start-b.start||a.end-b.end)
 for(const block of timeline) {
   block.spanMs=block.end-block.start
   if(block.gapMs)block.gapMs=Math.min(block.spanMs,block.gapMs)
 }
 const manualActivities=selected.map(({r,pieces})=>({...r,actualMs:r.end_at-r.start_at,countedMs:unionMs(pieces)}))
 const projectTotal=projects.reduce((sum,p)=>sum+p.activeMs,0)
 return {...report,tasks,projects:projects.filter(p=>p.activeMs>0),timeline,manualActivities,projectOverlap:projectTotal>combined,
   checks:{...report.checks,projectSumMatchesActive:projectTotal===combined},totals:{...report.totals,combinedActiveMs:combined,manualActiveMs:unionMs(manualPieces)}}
}
module.exports={applyManual,subtract}
