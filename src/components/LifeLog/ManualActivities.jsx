import { allowDiscard, useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { formatDuration } from './helpers'
import { useState } from 'react'
import { Plus, Pencil, Trash2 } from 'lucide-react'
import { saveManualActivity, deleteManualActivity } from '../../lib/api'
const localInput=(time)=>{const d=new Date(time);return new Date(time-d.getTimezoneOffset()*60000).toISOString().slice(0,16)}
export function manualDefaults(anchor,now=Date.now()){
 const day=new Date(anchor??now)
 const today=day.toDateString()===new Date(now).toDateString()
 // On historical days, keep both endpoints on the selected local date.
 const end=today?Math.max(now,day.setHours(0,1,0,0)):day.setHours(10,0,0,0)
 const start=Math.max(end-3600000,new Date(end).setHours(0,0,0,0))
 return {start:localInput(start),end:localInput(end)}
}
export default function ManualActivities({anchor,report,onChange,showToast}){
 const [form,setForm]=useState(null),[busy,setBusy]=useState(false)
 const [original,setOriginal]=useState(null)
 const dirty=!!form && JSON.stringify(form)!==JSON.stringify(original)
 useUnsavedChanges(dirty)
 const open=row=>{
   if (!allowDiscard(dirty)) return
   const next=row?{id:row.id,title:row.title,start:localInput(row.start_at),end:localInput(row.end_at),category:row.category,project:row.project,content:row.content,notes:row.notes,overlapPolicy:row.overlap_policy}:{title:'',...manualDefaults(anchor??report.range?.from),category:'其他',project:'',content:'',notes:'',overlapPolicy:''}
   setOriginal(next);setForm(next)
 }
 const set=(key,value)=>setForm(f=>({...f,[key]:value}))
 const start=Date.parse(form?.start),end=Date.parse(form?.end)
 const overlap=Number.isFinite(start)&&Number.isFinite(end)&&(report.tasks||[]).some(t=>t.source!=='manual'&&(t.segments||[]).some(s=>s.start<end&&s.end>start))
 const save=async e=>{e.preventDefault();setBusy(true);try{const res=await saveManualActivity({...form,start,end,overlapPolicy:form.overlapPolicy||(!overlap?'exclude-manual':'')});if(!res.ok)throw Error(res.error);setForm(null);onChange()}catch(err){showToast?.(err.message,'error')}finally{setBusy(false)}}
 const remove=async id=>{if(!window.confirm('删除这条手动活动？'))return;const res=await deleteManualActivity(id);if(res.ok)onChange();else showToast?.(res.error||'删除失败','error')}
 return <section className="card p-4"><div className="flex items-center justify-between"><h3 className="font-semibold text-sm">现实活动 <span className="badge">手动记录</span></h3><button type="button" className="btn btn-secondary btn-sm" onClick={()=>open(null)}><Plus size={14}/>添加活动</button></div>
 {form&&<form onSubmit={save} className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-xs">活动名称<input className="input mt-1" required value={form.title} onChange={e=>set('title',e.target.value)}/></label><label className="text-xs">分类<input className="input mt-1" value={form.category} onChange={e=>set('category',e.target.value)}/></label><label className="text-xs">开始<input className="input mt-1" required type="datetime-local" value={form.start} onChange={e=>set('start',e.target.value)}/></label><label className="text-xs">结束<input className="input mt-1" required type="datetime-local" value={form.end} onChange={e=>set('end',e.target.value)}/></label><label className="text-xs">所属项目<input className="input mt-1" value={form.project} onChange={e=>set('project',e.target.value)}/></label><label className="text-xs">活动内容<input className="input mt-1" value={form.content} onChange={e=>set('content',e.target.value)}/></label><label className="text-xs sm:col-span-2">备注<textarea className="input mt-1" value={form.notes} onChange={e=>set('notes',e.target.value)}/></label><label className="text-xs sm:col-span-2 text-warn">{overlap?'与电脑活动重叠，请选择计时方式':'如有重叠，请选择计时方式'}<select className="input mt-1" required value={form.overlapPolicy} onChange={e=>set('overlapPolicy',e.target.value)}><option value="">请选择</option><option value="exclude-manual">重叠时段归电脑活动</option><option value="exclude-computer">重叠时段归手动活动</option></select></label><div className="flex gap-2 sm:col-span-2"><button disabled={busy} className="btn btn-primary btn-sm">保存</button><button type="button" className="btn btn-secondary btn-sm" onClick={()=>{if(allowDiscard(dirty))setForm(null)}}>取消</button></div></form>}
 {(report.manualActivities||[]).map(row=><div key={row.id} className="mt-3 flex items-center justify-between gap-3 border-t border-border pt-3 text-xs"><span>{row.title} · {new Date(row.start_at).toLocaleString()} · {row.category||'其他'} · 实际 {formatDuration(row.end_at-row.start_at)} · 本期计入 {formatDuration(row.countedMs)}</span><div className="flex gap-2"><button type="button" aria-label="编辑活动" onClick={()=>open(row)}><Pencil size={14}/></button><button type="button" aria-label="删除活动" onClick={()=>remove(row.id)}><Trash2 size={14}/></button></div></div>)}
 </section>
}
