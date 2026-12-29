import ActivityBrief from './ActivityBrief'
import { useMemo, useState } from 'react'
import { PieChart, Pie, Cell, ResponsiveContainer } from 'recharts'
import { Activity, Clock3, Layers3, FolderGit2, Sparkles, Monitor, CalendarClock, Code2, Globe2, FileText, MessageSquare } from 'lucide-react'
import { ChartCard } from '../StatisticsView'
import { formatDuration, formatClock, CHART_COLORS, KIND_COLORS } from './helpers'
import { groupDisplayTasks, unionDuration, linkedWork } from './reportMath'
import WorkCard from './WorkCard'
import ManualActivities from './ManualActivities'

function AppIcon({name}) { const n=String(name||'').toLowerCase(); const Icon=/code|terminal|trae|cursor/.test(n)?Code2:/edge|chrome|firefox/.test(n)?Globe2:/office|word|pdf|powerpoint/.test(n)?FileText:/cherry|buddy|chat/.test(n)?MessageSquare:Monitor; return <Icon size={15}/> }
export default function OverviewTab({ anchor, report, loading, onOpenSummary, onChange, showToast }) {
  const [snapshot,setSnapshot]=useState(null)
  const [showAll,setShowAll]=useState(false)
  const tasks=useMemo(()=>groupDisplayTasks((report?.tasks||[]).filter(t=>t.kind==='work_candidate'||t.status==='associated'||t.visualEvidence?.length).slice().sort((a,b)=>(b.activeMs||0)-(a.activeMs||0))),[report])
  if(!report) return <div className="card p-8 text-center text-sm text-text-tertiary">{loading?'正在读取统计…':'暂无统计结果'}</div>
  const candidates=linkedWork(report.tasks||[],snapshot)
  const candidateSegments=candidates.flatMap(t=>t.segments||[]).filter(s=>Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.end>s.start)
  const candidateMs=candidateSegments.length ? unionDuration(candidateSegments) : null
  const projects=(report.projects||[]).filter(p=>p.project&&!/未识别|unknown/i.test(p.project)).slice(0,5)
  const apps=(report.apps||[]).slice(0,5), groups=new Map()
  const parts=[]
  candidates.forEach(t=>{const inferred=new Set((t.apps||[]).map(a=>/code|terminal|trae|cursor/i.test(a)?'开发':/powerpoint|word|excel|office/i.test(a)?'文档制作':/pdf/i.test(a)?'学习':null).filter(Boolean));const category=t.category || (inferred.size===1?[...inferred][0]:null);if(category) for(const s of t.segments||[]) if(Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.end>s.start) parts.push({...s,category})})
  let occupied=-Infinity
  parts.sort((a,b)=>a.start-b.start||a.end-b.end).forEach(s=>{const length=Math.max(0,s.end-Math.max(s.start,occupied));occupied=Math.max(occupied,s.end);groups.set(s.category,(groups.get(s.category)||0)+length)})
  const categories=[...groups].filter(([,value])=>value>0).map(([name,value])=>({name,value}))
  const range=report.range||{}, from=range.from, to=range.to, blocks=(report.timeline||[]).filter(b=>Number.isFinite(b.start)&&Number.isFinite(b.end)&&b.end>b.start)
  const effective=report.totals.combinedActiveMs??report.totals.activeMs
  const metrics=[[Activity,'有效活动时长',Number.isFinite(report.totals?.activeMs)?formatDuration(report.totals.combinedActiveMs??report.totals.activeMs):'暂无数据','含手动活动，重叠已去重'],[Clock3,'已识别工作时长',candidateMs===null?'待识别':formatDuration(candidateMs),'本地工作线索及与当前时间段匹配的报告主题，重叠只计一次'],[Layers3,'未分类时长',formatDuration(Math.max(0,effective-(candidateMs||0))),'有效活动中尚未识别为工作的部分'],[CalendarClock,'手动活动时长',formatDuration(report.totals.manualActiveMs||0),'按重叠选择去重后计入，已含在有效活动中'],[Layers3,'工作主题数',candidates.length?String(candidates.length):'待识别','按明确身份分组'],[FolderGit2,'涉及项目数',projects.length?String((report.projects||[]).filter(p=>p.project&&!/未识别|unknown/i.test(p.project)).length):'待识别','项目关联为推测']]
  return <div className="space-y-4">
    <ActivityBrief key={report.kind+report.label} report={report} tasks={tasks} saved={snapshot} setSaved={setSnapshot} onOpen={onOpenSummary} showToast={showToast}/>

    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">{metrics.map(([Icon,label,value,detail])=><div key={label} title={detail} className="card p-3"><div className="flex items-center justify-between"><span className="text-xs text-text-secondary">{label}</span><span className="rounded-xl bg-primary-soft p-2 text-primary"><Icon size={15}/></span></div><p className="mt-2 text-xl font-semibold text-text-primary">{value}</p><p className="sr-only">{detail}</p></div>)}</div>
    <ManualActivities anchor={anchor} report={report} onChange={onChange} showToast={showToast}/>
    <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
      <ChartCard title="工作分类" icon={<Layers3 size={15}/>}><div className="flex min-h-[150px] items-center gap-3">{categories.length?<><div className="h-36 w-36 shrink-0"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={categories} dataKey="value" innerRadius="65%" outerRadius="90%" stroke="none">{categories.map((_,i)=><Cell key={i} fill={CHART_COLORS[i%CHART_COLORS.length]}/>)}</Pie></PieChart></ResponsiveContainer></div><div className="space-y-2">{categories.map((c,i)=><p key={c.name} className="text-xs text-text-secondary"><span className="mr-2 inline-block h-2 w-2 rounded-full" style={{background:CHART_COLORS[i%CHART_COLORS.length]}}/>{c.name} · {formatDuration(c.value)}</p>)}<p className="text-[11px] text-text-tertiary">依据报告、手动记录与软件线索</p></div></>:<p className="w-full text-center text-xs text-text-tertiary">待识别工作分类</p>}</div></ChartCard>
      <ChartCard title="项目投入" icon={<FolderGit2 size={15}/>}><div className="space-y-3 py-2">{projects.map((p,i)=><div key={`${p.project}-${i}`}><div className="mb-1 flex justify-between gap-2 text-xs"><span className="truncate text-text-secondary">{p.project}</span><span className="shrink-0 text-text-tertiary">{formatDuration(p.activeMs)}</span></div><div className="h-1.5 rounded-full bg-surface-hover"><div className="h-full rounded-full bg-primary" style={{width:`${Math.min(100,100*p.activeMs/Math.max(1,projects[0].activeMs))}%`}}/></div></div>)}{!projects.length&&<p className="py-10 text-center text-xs text-text-tertiary">待识别项目</p>}<p className="text-[11px] text-text-tertiary">按项目关联统计，条长相对投入最多的项目</p></div></ChartCard>
      <ChartCard title="软件使用" icon={<Monitor size={15}/>}><div className="space-y-3 py-2">{apps.map(a=><div key={a.app} className="flex items-center gap-2"><span className="rounded-lg bg-primary-soft p-2 text-primary"><AppIcon name={a.app}/></span><div className="min-w-0 flex-1"><div className="mb-1 flex justify-between gap-2 text-xs"><span className="truncate text-text-secondary">{a.app}</span><span className="shrink-0 text-text-tertiary">{formatDuration(a.activeMs)}</span></div><div className="h-1.5 rounded-full bg-surface-hover"><div className="h-full rounded-full bg-primary" style={{width:`${Math.min(100,100*a.activeMs/Math.max(1,report.totals?.activeMs||0))}%`}}/></div></div></div>)}{!apps.length&&<p className="py-10 text-center text-xs text-text-tertiary">暂无软件活动</p>}</div></ChartCard>
    </div>
    <ChartCard title="活动时间轴" icon={<CalendarClock size={15}/>}><div className="relative h-8 overflow-hidden rounded-lg bg-surface-hover">{Number.isFinite(from)&&to>from&&blocks.map((b,i)=><span key={i} title={`${formatClock(b.start)} - ${formatClock(b.end)} ${b.label||b.kind}`} className="absolute top-0 h-full" style={{left:`${Math.max(0,100*(b.start-from)/(to-from))}%`,width:`${Math.max(0,100*(Math.min(to,b.end)-Math.max(from,b.start))/(to-from))}%`,background:KIND_COLORS[b.kind]||KIND_COLORS.unknown}}/>)}</div><div className="mt-2 flex justify-between text-[11px] text-text-tertiary"><span>{Number.isFinite(from)?formatClock(from).slice(0,5):'--:--'}</span><span>活动 · 手动 · 空闲 · 离开 · 未观测</span><span>{Number.isFinite(to)?(to-from<=25*3600000&&formatClock(to).slice(0,5)==='00:00'?'24:00':formatClock(to).slice(0,5)):'--:--'}</span></div></ChartCard>
    <section><div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-semibold text-text-primary">主要工作与线索</h3>{tasks.length>4&&<button type="button" className="btn btn-ghost btn-xs" onClick={()=>setShowAll(v=>!v)}>{showAll?'收起':`查看全部 ${tasks.length} 项`}</button>}</div>{tasks.length?<div className="grid gap-3 lg:grid-cols-2">{tasks.slice(0,showAll?40:4).map((t,i)=><WorkCard key={`${t.id}-${i}`} item={t}/>)}</div>:<div className="card p-7 text-center text-xs text-text-tertiary">暂无工作线索</div>}</section>
  </div>
}
