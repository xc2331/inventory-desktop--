import { allowDiscard, useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { useState } from 'react'
import { ChevronDown, Code2, FileText, Globe2, MessageSquare, Monitor, CheckCircle2, Pencil, Link2, ShieldCheck } from 'lucide-react'
import { formatDuration } from './helpers'

const categories = ['科研', '学习', '开发', '文档制作', '沟通', '娱乐', '其他']
function iconFor(item) {
  const text = `${item.category || ''} ${(item.apps || []).join(' ')}`.toLowerCase()
  if (/code|开发|terminal|trae|cursor/.test(text)) return Code2
  if (/浏览|edge|chrome|科研|论文/.test(text)) return Globe2
  if (/chat|studio|buddy|沟通/.test(text)) return MessageSquare
  if (/office|powerpoint|文档|word|pdf/.test(text)) return FileText
  return Monitor
}
const sourceNames = { manual:'手动记录', window:'窗口', context:'文档上下文', file:'文件变化', browser:'网页', visual_model:'视觉识别', user_confirmation:'用户确认' }

export default function WorkCard({ item, onSave, onConfirmComplete, busy = false }) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState(null)
  const Icon = iconFor(item)
  const apps = item.apps || []
  const visuals = item.visualEvidence || []
  const refs = Array.isArray(item.evidenceRefs) ? item.evidenceRefs : Array.isArray(item.evidence) ? item.evidence : []
  const files = item.files || []
  const pages = item.pages || []
  const category = item.category || (item.kind === 'work_candidate' ? '工作线索' : '待分类')
  const details = item.content || item.visualSummaries?.[0]?.content || visuals[0]?.result?.content || ''
  const progress = item.progress || '暂无具体进展'
  const editable = typeof onSave === 'function'
  const initialForm = {theme:item.theme || '',content:item.content || '',progress:item.progress || '',category:item.category || '其他'}
  const dirty = editing && Object.keys(initialForm).some(k => form[k] !== initialForm[k])
  useUnsavedChanges(dirty)
  const beginEdit = () => { setForm(initialForm); setEditing(true); setExpanded(true) }
  const save = async () => { if (await onSave(item, form)) setEditing(false) }
  return (
    <article className="group overflow-hidden rounded-2xl border border-border bg-surface shadow-card transition-smooth hover:border-primary/30">
      <button type="button" onClick={() => setExpanded(x => !x)} aria-expanded={expanded} className="flex w-full items-start gap-3.5 p-4 text-left sm:p-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary"><Icon size={19} /></span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2"><span className="truncate text-sm font-semibold text-text-primary">{item.theme || '未命名活动'}</span><span className="badge badge-primary">{category}</span>{item.progressStatus === 'completed' && item.evidence === 'user_confirmed' && <span className="badge badge-ok">已确认完成</span>}</span>
          <span className="mt-1.5 block line-clamp-2 text-xs leading-relaxed text-text-secondary">{details || progress}</span>
          <span className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-tertiary"><span>{apps.length ? apps.slice(0, 3).join(' · ') : item.source === 'manual' ? '手动记录' : '软件未识别'}</span>{item.project && <span>{item.project}</span>}<span className="badge">{item.source === 'manual' ? '手动记录' : item.evidence === 'user_confirmed' ? '用户确认' : '推测'}</span>{item.displayMembers?.length > 1 && <span>{item.displayMembers.length} 个活动片段组</span>}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2"><span className="text-sm font-semibold tabular-nums text-text-primary">{Number.isFinite(item.activeMs) ? formatDuration(item.activeMs) : '—'}</span><ChevronDown size={15} className={`text-text-tertiary transition-transform ${expanded ? 'rotate-180' : ''}`} /></span>
      </button>
      {expanded && <div className="space-y-4 border-t border-border bg-bg/40 px-4 py-4 sm:px-5">
        {editing ? <div className="grid gap-3">
          <label className="text-xs text-text-secondary">工作主题<input className="input mt-1" value={form.theme} onChange={e => setForm(f => ({...f,theme:e.target.value}))} /></label>
          <label className="text-xs text-text-secondary">具体内容<textarea className="input mt-1 min-h-[72px]" value={form.content} onChange={e => setForm(f => ({...f,content:e.target.value}))} /></label>
          <div className="grid gap-3 sm:grid-cols-2"><label className="text-xs text-text-secondary">进展说明<input className="input mt-1" value={form.progress} onChange={e => setForm(f => ({...f,progress:e.target.value}))} /></label><label className="text-xs text-text-secondary">工作分类<select className="input mt-1" value={form.category} onChange={e => setForm(f => ({...f,category:e.target.value}))}>{![...categories].includes(form.category) && <option value={form.category}>{form.category}</option>}{categories.map(c=><option key={c} value={c}>{c}</option>)}</select></label></div>
          <div className="flex justify-end gap-2"><button className="btn btn-secondary btn-sm" type="button" onClick={() => { if (allowDiscard(dirty)) setEditing(false) }}>取消</button><button className="btn btn-primary btn-sm" type="button" disabled={busy} onClick={save}>保存修改</button></div>
        </div> : <>
          <div><p className="text-[11px] font-medium uppercase tracking-wider text-text-tertiary">进展</p><p className="mt-1 text-xs leading-relaxed text-text-secondary">{progress}</p></div>
          {item.displayMembers?.length > 1 && <details className="text-xs text-text-secondary"><summary className="cursor-pointer">查看 {item.displayMembers.length} 个原始活动组及证据</summary><div className="mt-2 space-y-2">{item.displayMembers.map((m,i)=><div key={m.id || i} className="rounded-lg bg-surface p-2"><p>{(m.apps || []).join('、') || '软件未识别'} · {Number.isFinite(m.activeMs) ? formatDuration(m.activeMs) : '时长未知'} · 置信度 {m.confidence || '未知'}</p><p className="mt-1 text-text-tertiary">{(m.evidence || []).map(e=>`${sourceNames[e.source] || e.source} #${e.id}`).join('、') || '暂无证据'}</p></div>)}</div></details>}
          <div className="grid gap-3 sm:grid-cols-2"><div><p className="text-[11px] font-medium text-text-tertiary">关联文件</p><p className="mt-1 break-all text-xs text-text-secondary">{files.length ? files.slice(0, 8).join('、') : '暂无文件证据'}</p></div><div><p className="text-[11px] font-medium text-text-tertiary">相关网页</p>{pages.length ? pages.slice(0, 5).map((p,i)=><p key={i} className="mt-1 truncate text-xs text-text-secondary" title={p.url || p.title}>{p.title || p.domain || '网页记录'}</p>) : <p className="mt-1 text-xs text-text-secondary">暂无网页证据</p>}</div></div>
          <details className="text-xs text-text-tertiary"><summary className="flex cursor-pointer list-none items-center gap-1.5"><ShieldCheck size={14} />识别证据 · {refs.length + visuals.length} 条 <ChevronDown size={13} /></summary><div className="mt-2 space-y-1 rounded-lg bg-surface p-3">{visuals.slice(0,4).map((v,i)=><p key={i}>视觉推断：{v.result?.content || v.result?.theme || '无具体文字'}</p>)}{refs.slice(0,12).map((r,i)=><p key={i}><Link2 size={11} className="mr-1 inline" />{sourceNames[r.source] || r.source} #{r.id}</p>)}{!refs.length && !visuals.length && <p>暂无可追溯证据</p>}</div></details>
          {editable && <div className="flex flex-wrap justify-end gap-2"><button type="button" className="btn btn-secondary btn-sm" onClick={beginEdit}><Pencil size={13} />编辑与分类</button>{item.progressStatus !== 'completed' && onConfirmComplete && <button type="button" className="btn btn-soft btn-sm" disabled={busy} onClick={() => onConfirmComplete(item)}><CheckCircle2 size={13} />确认完成</button>}</div>}
        </>}
      </div>}
    </article>
  )
}
