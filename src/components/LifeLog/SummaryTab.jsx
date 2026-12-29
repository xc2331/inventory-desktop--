import { allowDiscard, hasUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { useCallback, useEffect, useState } from 'react'
import { Sparkles, RefreshCw, CheckCircle2, AlertTriangle, Loader2, FileText, ChevronDown } from 'lucide-react'
import { ChartCard } from '../StatisticsView'
import { getSettings, lifelogSummary } from '../../lib/api'
import { formatDateTime, isReportEmpty } from './helpers'
import WorkReport from './WorkReport'

const splitCategories = value => String(value || '').split(/[\n,，]/).map(s=>s.trim()).filter(Boolean)
export default function SummaryTab({ report, kind, anchor, showToast, initialDraftId, onOpenDraft }) {
  const [providers,setProviders]=useState([]), [providerId,setProviderId]=useState('')
  const [draftId,setDraftId]=useState(''), [draft,setDraft]=useState(null), [bodyText,setBodyText]=useState('')
  const [drafts,setDrafts]=useState([]), [busy,setBusy]=useState('load'), [error,setError]=useState(''), [warning,setWarning]=useState('')
  const [includeWorkEvidence,setIncludeWorkEvidence]=useState(false), [customCategories,setCustomCategories]=useState(''), [confirming,setConfirming]=useState(false)
  const hasData=!isReportEmpty(report)
  const refreshDrafts=useCallback(async()=>{ try { const r=await lifelogSummary.drafts();setDrafts(r?.drafts || []) } catch { setDrafts([]) } },[])
  const apply = useCallback(r => {
    setDraftId(r.draftId || '')
    setDraft(r.draft || null)
    setBodyText(r.bodyText || '')
    setWarning(r.warning || '')
    setError('')
    setConfirming(false)
  }, [])
  useEffect(() => {
    let live = true
    getSettings().then(s => {
      if (!live) return
      setProviders(Array.isArray(s?.aiProviders) ? s.aiProviders : [])
      setProviderId(s?.aiSelectedId || '')
    }).catch(() => {})
    return () => { live = false }
  }, [])

  // A local read never generates a report. Only restore a matching period,
  // with an explicitly opened version taking precedence over the latest edit.
  useEffect(() => {
    let live = true
    async function restore() {
      const list = await lifelogSummary.drafts()
      if (!live) return
      if (!list?.ok) throw new Error(list?.error || '读取草稿失败')
      const rows = (list.drafts || []).slice().sort((a,b) => b.updatedAt - a.updatedAt)
      setDrafts(rows)
      const matches = rows.filter(d => d.kind === kind && d.label === report.label)
      const target = matches.find(d => d.draftId === initialDraftId) || matches[0]
      if (!target) return
      const r = await lifelogSummary.getDraft({draftId: target.draftId})
      if (!live) return
      if (!r?.ok) throw new Error(r?.error || '读取草稿失败')
      if (r.draft.kind === kind && r.draft.range?.from === report.range.from) apply(r)
    }
    setBusy('load')
    restore().catch(e => { if (live) setError(e.message) })
      .finally(() => { if (live) setBusy('') })
    return () => { live = false }
  }, [kind, report.label, report.range.from, initialDraftId, apply])
  const run = async(name,fn)=>{setBusy(name);setError('');try{const r=await fn();if(!r?.ok)throw new Error(r?.error||'操作失败');return r}catch(e){setError(e.message||'操作失败');return null}finally{setBusy('')}}
  async function open(draftId) {
    if (!allowDiscard()) return
    const r = await run('load', () => lifelogSummary.getDraft({ draftId }))
    if (!r) return
    if (r.draft.kind === kind && r.draft.range?.from === report.range.from) apply(r)
    else onOpenDraft(r.draftId, r.draft)
  }
  const params=()=>({providerId:providerId||undefined,includeWorkEvidence,workCategories:splitCategories(customCategories)})
  const generate=async()=>{if(!allowDiscard())return;const r=await run('generate',()=>lifelogSummary.generate({kind,anchor,...params()}));if(r){apply(r);refreshDrafts()}}
  const regenerate=async()=>{if(!allowDiscard())return;const r=await run('regenerate',()=>lifelogSummary.regenerate({draftId,...params()}));if(r){apply(r);refreshDrafts();showToast?.('草稿已重新生成','success')}}
  const editItem=async(item,patch)=>{const r=await run('edit',()=>lifelogSummary.edit({draftId,patch:{summary:{workItems:[{taskIds:item.taskIds || [],manualId:item.manualId,...patch}]}}}));if(!r)return false;apply(r);showToast?.('修改已保存到草稿','success');return true}
  const complete=async item=>{if(!window.confirm('确认这项工作已经完成？这将作为你的人工确认记录。'))return;await editItem(item,{progressStatus:'completed',confirmCompleted:true})}
  const confirm=async()=>{if(hasUnsavedChanges()){showToast?.('请先保存工作卡片的修改','error');return;}const r=await run('confirm',()=>lifelogSummary.confirm({draftId}));if(r){setDraft(null);setDraftId('');setBodyText('');setConfirming(false);refreshDrafts();showToast?.(`已确认归档 v${r.saved?.version || 1}`,'success')}}
  return <div className="space-y-5">
    <div className="card p-4"><div className="flex flex-wrap items-center gap-2"><span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-soft text-primary"><Sparkles size={17} /></span><div className="min-w-0 flex-1"><p className="text-sm font-semibold text-text-primary">生成工作报告</p><p className="mt-0.5 text-[11px] text-text-tertiary">将已记录的工作线索整理成主题</p></div><select className="input h-8 w-44 py-0 text-xs" value={providerId} onChange={e=>setProviderId(e.target.value)} aria-label="选择模型供应商"><option value="">当前选中的模型</option>{providers.map(p=><option key={p.id} value={p.id}>{p.name || p.id}（{p.model || '未填模型'}）</option>)}</select><button type="button" className="btn btn-primary btn-sm" disabled={!hasData || !!busy} onClick={generate}>{busy==='generate'?<Loader2 size={14} className="animate-spin"/>:<Sparkles size={14}/>}生成报告</button>{draftId && <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={regenerate}><RefreshCw size={14} className={busy==='regenerate'?'animate-spin':''}/>重新生成</button>}</div>
      <label className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-text-secondary"><input type="checkbox" className="mt-0.5 accent-emerald-600" checked={includeWorkEvidence} onChange={e=>setIncludeWorkEvidence(e.target.checked)}/><span>允许向所选服务发送精简的窗口标题、文档名、网页标题、Git 状态和视觉识别文字。不发送截图、完整路径或完整网址；内容仍可能敏感。</span></label>
      {includeWorkEvidence && <label className="mt-2 block text-xs text-text-secondary">自定义分类（可选，逗号分隔）<input className="input mt-1" value={customCategories} onChange={e=>setCustomCategories(e.target.value)} placeholder="例如：设计、运营" /></label>}
      {!hasData && <p className="mt-2 text-xs text-text-tertiary">该时段没有记录，暂时无法生成报告。</p>}
    </div>
    {error && <div className="card flex items-center gap-2 border-danger/40 p-4 text-xs text-danger"><AlertTriangle size={15}/>{error}</div>}
    {busy === 'load' ? <p role="status" className="text-sm text-text-secondary">正在读取草稿…</p> : draft ? <>
      {draft.needsReview && <div className="flex items-center gap-2 rounded-xl border border-warn/30 bg-warn-soft/40 px-4 py-3 text-xs text-text-secondary"><AlertTriangle size={15} className="shrink-0 text-warn"/>报告包含待核实的推断，确认完成前请查看证据。</div>}
      <WorkReport key={draftId} body={draft.summary} stats={draft.stats} label={draft.label} kind={draft.kind} draft onSave={editItem} onConfirmComplete={complete} busy={!!busy}/>
      <div className="flex flex-wrap items-center justify-end gap-2">{!confirming ? <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={()=>setConfirming(true)}><CheckCircle2 size={14}/>确认并归档</button> : <div className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/30 bg-primary-soft px-3 py-2"><span className="text-xs text-text-primary">确认后会保存为新版本{draft.needsReview ? '，待核实标记会保留' : ''}。</span><button type="button" className="btn btn-primary btn-xs" disabled={!!busy} onClick={confirm}>确认归档</button><button type="button" className="btn btn-ghost btn-xs" onClick={()=>setConfirming(false)}>取消</button></div>}</div>
      <details className="card p-4"><summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-text-secondary"><FileText size={14}/>技术信息与完整文字 <ChevronDown size={13}/></summary><div className="mt-3 space-y-2 text-xs text-text-tertiary"><p>模型：{draft.model?.model || '未知'} · 提示词：{draft.promptVersion || '未知'} · {formatDateTime(draft.generatedAt)}</p>{(draft.reviewReasons||[]).map(x=><p key={x}>{x}</p>)}{warning && <p>{warning}</p>}<pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-bg p-3 leading-relaxed">{bodyText}</pre></div></details>
    </> : <div className="card flex flex-col items-center gap-3 p-12 text-center"><span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-soft text-primary"><FileText size={21}/></span><p className="text-sm font-semibold text-text-primary">还没有这段时间的报告</p><p className="max-w-md text-xs leading-relaxed text-text-tertiary">选择服务并生成草稿；草稿保存在本机，确认后归档。</p></div>}
    {drafts.length>0 && <details className="card p-4"><summary className="cursor-pointer text-xs text-text-secondary">未归档草稿 · {drafts.length} 份</summary><div className="mt-3 space-y-2">{drafts.map(d=><div key={d.draftId} className="flex items-center gap-2 rounded-lg bg-bg p-2 text-xs"><span className="flex-1 text-text-secondary">{d.label} · {formatDateTime(d.updatedAt)}</span><button type="button" className="btn btn-soft btn-xs" disabled={!!busy||d.draftId===draftId} onClick={() => open(d.draftId)}>{d.draftId===draftId?'当前':'打开'}</button></div>)}</div></details>}
  </div>
}
