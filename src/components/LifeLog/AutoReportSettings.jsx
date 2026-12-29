import { useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { useEffect, useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { ChartCard } from '../StatisticsView'
import { getLifeLogAutoReport, saveLifeLogAutoReport, skipLifeLogAutoReport } from '../../lib/api'
const kinds=[['day','日报'],['week','周报'],['month','月报']]
const describe=row=>row?.status==='running'?'生成中':row?.status==='pending'?(row.attempts?`等待重试 · ${row.last_reason==='failed:authorization'?'授权失效':row.last_reason==='failed:service'?'模型服务调用失败':'生成失败'}`:'等待空闲处理'):row?.status==='complete'?'已处理':'暂无待处理任务'
export default function AutoReportSettings({showToast,onOpenAISettings}){
 const [data,setData]=useState(null),[schedule,setSchedule]=useState(null),[providerId,setProviderId]=useState(''),[authorize,setAuthorize]=useState(false),[busy,setBusy]=useState(false)
 const refresh=async()=>{try{const r=await getLifeLogAutoReport();if(r.ok){setData(r);return r}}catch{}return null}
 useEffect(()=>{let live=true;getLifeLogAutoReport().then(r=>{if(live&&r.ok){setData(r);setSchedule(r.schedule);setProviderId(r.providerId);setAuthorize(r.authorized)}}).catch(()=>{});const t=setInterval(refresh,15000);return()=>{live=false;clearInterval(t)}},[])
 useEffect(() => {
   let live = true
   const sync = async () => {
     setAuthorize(false)
     const r = await getLifeLogAutoReport().catch(() => null)
     if (!live || !r?.ok) return
     setData(r)
     setProviderId(id => r.providers.some(p => p.id === id) ? id : '')
     if (r.authorized && r.providerId === providerId) setAuthorize(true)
   }
   window.addEventListener('ai:providers-saved', sync)
   return () => {
     live = false
     window.removeEventListener('ai:providers-saved', sync)
   }
 }, [providerId])
 useUnsavedChanges(!!schedule && !!data && (JSON.stringify(schedule) !== JSON.stringify(data.schedule)
   || providerId !== data.providerId || authorize !== data.authorized))
 const save=async()=>{setBusy(true);try{const r=await saveLifeLogAutoReport({schedule,providerId,authorize});if(!r.ok)throw Error(r.error);const saved=await refresh();if(saved){setSchedule(saved.schedule);setProviderId(saved.providerId);setAuthorize(saved.authorized)}showToast?.('自动报告设置已保存','success')}catch(e){showToast?.(e.message,'error')}finally{setBusy(false)}}
 if(!data||!schedule)return null
 return <ChartCard title="自动工作报告" icon={<CalendarClock size={15}/>} action={<button type="button" className="btn btn-secondary btn-sm" onClick={onOpenAISettings}>管理 AI 服务</button>}>
 <p className="text-xs text-text-secondary">空闲 5 分钟后处理，优先完成待识别截图。最多排队 3 份，每份至少间隔 5 分钟。报告保存为草稿，确认后归档。</p>
 {Object.values(data.schedule).some(item=>item.enabled)&&<button type="button" className="btn btn-secondary btn-sm mt-3" disabled={!data.supported||busy} onClick={async()=>{if(!window.confirm('跳过当前待处理的自动报告及之前错过的计划？'))return;setBusy(true);try{const r=await skipLifeLogAutoReport();if(!r.ok)throw Error(r.error);await refresh();showToast?.('已跳过之前的待处理计划','success')}catch(e){showToast?.(e.message,'error')}finally{setBusy(false)}}}>跳过之前的计划（{data.pending}）</button>}
 {!data.supported&&<p className="mt-2 text-xs text-warn">自动报告仅在轻量后台运行时可用。</p>}
 {Object.values(data.schedule).some(item=>item.enabled)&&!data.authorized&&<p className="mt-2 text-xs text-warn">报告服务配置已变化或授权已失效，请核对服务并重新授权。</p>}
 <div className="mt-3 space-y-3">{kinds.map(([kind,label])=>{const option=schedule[kind],row=data.status?.[kind];return <div key={kind} className="rounded-xl border border-border p-3"><div className="flex flex-wrap items-center gap-3"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={option.enabled} onChange={e=>setSchedule(s=>({...s,[kind]:{...s[kind],enabled:e.target.checked}}))}/>{label}</label><input aria-label={`${label}生成时间`} type="time" className="input w-auto" value={option.time} onChange={e=>setSchedule(s=>({...s,[kind]:{...s[kind],time:e.target.value}}))}/></div><p className="mt-2 text-xs text-text-tertiary">{describe(row)} · 上次生成 {row?.lastGeneratedAt?new Date(row.lastGeneratedAt).toLocaleString():'暂无'} · 下次计划 {row?.nextAt?new Date(row.nextAt).toLocaleString():'未开启'}</p></div>})}</div>
 <label className="mt-3 block text-xs">报告模型<select className="input mt-1" value={providerId} onChange={e=>{setProviderId(e.target.value);setAuthorize(false)}}><option value="">请选择 AI 服务</option>{data.providers.map(p=><option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}</select></label>
 <label className="mt-3 flex items-start gap-2 text-xs text-text-secondary"><input type="checkbox" checked={authorize} onChange={e=>setAuthorize(e.target.checked)}/>允许自动向所选服务发送脱敏工作证据以生成报告。服务配置变化后需重新授权。</label>
 <div className="mt-3 flex justify-end"><button type="button" className="btn btn-primary btn-sm" disabled={busy||!data.supported} onClick={save}>保存自动报告设置</button></div>
 </ChartCard>
}
