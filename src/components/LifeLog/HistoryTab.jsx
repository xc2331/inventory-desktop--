import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { History, RefreshCw, Trash2, AlertTriangle, Loader2, FileEdit, ChevronDown } from 'lucide-react'
import ConfirmDialog from '../ConfirmDialog'
import { lifelogSummary } from '../../lib/api'
import { formatDateTime, KIND_LABELS } from './helpers'
import WorkReport from './WorkReport'

const filters=[['','全部'],['day','日'],['week','周'],['month','月']]
export default function HistoryTab({initialId, showToast, onOpenDraft }) {
  const [periodType,setPeriodType]=useState(''), [rows,setRows]=useState([]), [loading,setLoading]=useState(true), [error,setError]=useState('')
  const [selectedId,setSelectedId]=useState(initialId??null), [category,setCategory]=useState(''), [date,setDate]=useState(''), [deleteTarget,setDeleteTarget]=useState(null), [busy,setBusy]=useState(false)
  const [detail,setDetail] = useState(null)
  const [count,setCount] = useState(40)
  const revision = useRef(0)
  const load = useCallback(async()=>{
    const id = ++revision.current
    setLoading(true)
    try {
      const r = await lifelogSummary.history({periodType:periodType||null,indexOnly:true})
      if (id !== revision.current) return
      if (!r?.ok) throw Error(r?.error||'历史查询失败')
      setRows(r.rows||[])
      setError('')
    } catch(e) {
      if (id === revision.current) { setError(e.message); setRows([]) }
    } finally { if (id === revision.current) setLoading(false) }
  },[periodType])
  useEffect(()=>{load();return ()=>{revision.current++}},[load])
  const categories=useMemo(()=>[...new Set(rows.flatMap(r=>r.categories))],[rows])
  const visible=useMemo(()=>rows.filter(r=>{
    const at = date ? new Date(date+'T00:00:00').getTime() : null
    const dateMatches = !date || (Number.isFinite(r.range?.from) && Number.isFinite(r.range?.to) ? at >= r.range.from && at < r.range.to : String(r.periodLabel).includes(date))
    return dateMatches && (!category || r.categories.includes(category))
  }),[rows,date,category])
  useEffect(()=>{setCount(40)},[periodType,date,category])
  const activeId = visible.some(r=>r.id===selectedId) ? selectedId : null
  useEffect(()=>{
    let live=true
    setDetail(null)
    if (activeId != null) {
      const index=visible.findIndex(r=>r.id===activeId)
      setCount(n=>Math.max(n,index+1))
      lifelogSummary.get({id:activeId}).then(r=>{
        if (!live) return
        if (r?.ok) setDetail(r.row)
        else setError(r?.error||'读取报告失败')
      }).catch(e=>{if(live)setError(e.message)})
    }
    return ()=>{live=false}
  },[activeId,visible])
  const selected=detail?.id===activeId ? detail : null
  const groups=useMemo(()=>{const result=new Map(); for(const row of visible.slice(0,count)){const date=Number.isFinite(row.range?.from)?new Date(row.range.from):new Date(row.confirmedAt);const label=Number.isNaN(date.getTime())?'日期未知':`${date.getFullYear()} 年 ${date.getMonth()+1} 月`;if(!result.has(label))result.set(label,[]);result.get(label).push(row)}return [...result]},[visible,count])
  const remove=async()=>{if(!deleteTarget)return;setBusy(true);try{const r=await lifelogSummary.remove({id:deleteTarget.id});if(!r?.ok)throw Error(r?.error||'删除失败');if(selectedId===deleteTarget.id)setSelectedId(null);showToast?.('已删除该归档','success');await load()}catch(e){showToast?.(e.message,'error')}finally{setBusy(false);setDeleteTarget(null)}}
  const fork=async()=>{if(!selected)return;setBusy(true);try{const r=await lifelogSummary.fork({id:selected.id});if(!r?.ok)throw Error(r?.error||'创建草稿失败');onOpenDraft?.(r.draftId, r.draft)}catch(e){showToast?.(e.message,'error')}finally{setBusy(false)}}
  return <div className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-xl font-semibold tracking-tight text-text-primary">历史归档</h2><p className="mt-1 text-xs text-text-tertiary">按日期、周期与分类查找已确认的报告。</p></div><button type="button" onClick={load} className="btn btn-secondary btn-sm" disabled={loading}><RefreshCw size={14} className={loading?'animate-spin':''}/>刷新</button></div>
    <div className="card flex flex-wrap items-center gap-3 p-3"><div className="segmented" role="group" aria-label="按周期筛选">{filters.map(([key,label])=><button key={key} type="button" data-active={periodType===key} className="segmented-item" onClick={()=>{setPeriodType(key);setSelectedId(null)}}>{label}</button>)}</div><input type="date" aria-label="按日期筛选归档" value={date} onChange={e=>{setDate(e.target.value);setSelectedId(null)}} className="input h-8 w-36 py-0 text-xs"/><select className="input h-8 w-32 py-0 text-xs" aria-label="按工作分类筛选" value={category} onChange={e=>{setCategory(e.target.value);setSelectedId(null)}}><option value="">全部分类</option>{categories.map(c=><option key={c} value={c}>{c}</option>)}</select>{(date||category)&&<button type="button" className="btn btn-ghost btn-xs" onClick={()=>{setDate('');setCategory('')}}>清除筛选</button>}</div>
    {error ? <p className="card flex items-center gap-2 p-4 text-xs text-danger"><AlertTriangle size={14}/>{error}</p> : loading ? <p className="flex items-center justify-center gap-2 py-12 text-xs text-text-tertiary"><Loader2 size={14} className="animate-spin"/>正在读取归档…</p> : visible.length === 0 ? <div className="card flex flex-col items-center gap-3 p-12 text-center"><span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-soft text-primary"><History size={21}/></span><p className="text-sm font-semibold text-text-primary">没有找到报告</p><p className="text-xs text-text-tertiary">确认归档后可在这里查看不同周期和版本。</p></div> : <div className="grid items-start gap-4 xl:grid-cols-[255px_minmax(0,1fr)]"><div className="space-y-4">{groups.map(([group,entries])=><div key={group} className="space-y-2"><h3 className="px-1 text-xs font-semibold text-text-secondary">{group}</h3>{entries.map(row=><button key={row.id} type="button" onClick={()=>setSelectedId(row.id)} className={`w-full rounded-2xl border p-4 text-left transition-smooth ${selectedId===row.id?'border-primary bg-primary-soft':'border-border bg-surface hover:bg-surface-hover'}`}><div className="flex items-center gap-2"><span className="text-[11px] font-medium text-primary">{KIND_LABELS[row.periodType] || row.periodType}报告</span><span className="ml-auto badge">v{row.version}</span></div><p className="mt-2 text-sm font-semibold text-text-primary">{row.periodLabel}</p><p className="mt-1 line-clamp-2 text-xs leading-relaxed text-text-secondary">{row.headline || '已确认的工作总结'}</p><p className="mt-3 text-[11px] text-text-tertiary">{formatDateTime(row.confirmedAt)}</p></button>)}</div>)}{count<visible.length&&<button type="button" className="btn btn-secondary w-full" onClick={()=>setCount(n=>n+40)}>加载更多 · 剩余 {visible.length-count} 份</button>}</div><div className="min-w-0">{activeId!=null&&!selected ? <p role="status" className="p-6 text-sm">正在读取报告…</p> : selected ? <div className="space-y-4"><div className="flex justify-end gap-2"><button type="button" onClick={fork} disabled={busy} className="btn btn-secondary btn-sm"><FileEdit size={14}/>复制为草稿编辑</button><button type="button" onClick={()=>setDeleteTarget(selected)} className="btn btn-danger-ghost btn-icon btn-sm" aria-label="删除这条总结"><Trash2 size={14}/></button></div><WorkReport body={selected.body || {}} stats={selected.stats || {}} label={selected.periodLabel} kind={selected.periodType} version={selected.version}/><details className="card p-4"><summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-text-secondary">归档信息与完整正文 <ChevronDown size={13}/></summary><p className="mt-3 text-xs text-text-tertiary">确认于 {formatDateTime(selected.confirmedAt)} · 模型 {selected.model?.model || '未知'}</p>{selected.needsReview && <p className="mt-2 text-xs text-warn">归档时仍有待核实内容。</p>}<pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-bg p-3 text-xs text-text-secondary">{selected.bodyText}</pre></details></div> : <div className="card flex min-h-[300px] flex-col items-center justify-center gap-2 text-center"><History size={24} className="text-text-tertiary"/><p className="text-sm font-medium text-text-primary">选择一份归档</p><p className="text-xs text-text-tertiary">报告将在这里展开，使用归档时的统计快照。</p></div>}</div></div>}
    <ConfirmDialog open={!!deleteTarget} title="删除这条总结？" message={deleteTarget?`将删除「${deleteTarget.periodLabel}」的第 v${deleteTarget.version} 版。`:''} onConfirm={remove} onCancel={()=>setDeleteTarget(null)}/>
  </div>
}
