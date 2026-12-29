import { allowDiscard, useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { useEffect, useState } from 'react'
import { lifelogSummary } from '../../lib/api'
import { formatDuration } from './helpers'

export default function ActivityBrief({report,tasks,saved,setSaved,onOpen,showToast}) {

  const [editing,setEditing]=useState(false)
  const [text,setText]=useState('')
  const [busy,setBusy]=useState(false)
  useEffect(()=>{
    let live=true
    async function read(){
      const list=await lifelogSummary.drafts()
      const draft=list.drafts?.filter(d=>d.kind===report.kind&&d.label===report.label)
        .sort((a,b)=>b.updatedAt-a.updatedAt)[0]
      if(draft){
        const data=await lifelogSummary.getDraft({draftId:draft.draftId})
        if(data.ok)return {draftId:draft.draftId,stats:data.draft.stats,body:data.draft.summary}
      }
      const history=await lifelogSummary.history({periodType:report.kind,periodLabel:report.label,limit:1})
      const row=history.rows?.find(r=>r.periodLabel===report.label)
      return row && {id:row.id,stats:row.stats,body:row.body}
    }
    read().then(value=>{if(live)setSaved(value)}).catch(()=>{if(live)setSaved(null)})
    return ()=>{live=false}
  },[report.kind,report.label])
  const period={day:'当日',week:'本周',month:'本月'}[report.kind]||'本期'
  const title=report.kind==='day'&&new Date(report.range.from).toDateString()===new Date().toDateString()?'今日':period
  const rows=(saved?.body?.workItems?.length?saved.body.workItems:tasks)
    .filter(t=>t.activeMs>0 && t.theme && t.theme!=='未归属活动')
    .sort((a,b)=>b.activeMs-a.activeMs).slice(0,4)
  const headline=saved?.body?.headline || (rows.length?'记录中投入时间较多的活动有'+rows.slice(0,3).map(t=>t.theme).join('、')+'。':'现有线索不足以概括具体工作。')
  const dirty = editing && text !== headline
  useUnsavedChanges(dirty)
  async function draftId(){
    if(saved?.draftId)return saved.draftId
    if(!saved?.id)return null
    const copy=await lifelogSummary.fork({id:saved.id})
    if(!copy.ok)throw Error(copy.error)
    setSaved({...saved,draftId:copy.draftId})
    return copy.draftId
  }
  async function act(save){
    if(!save && !allowDiscard())return
    setBusy(true)
    try{
      if(!save && saved?.id)return onOpen(null,saved.id)
      const id=await draftId()
      if(!save)return onOpen(id)
      const result=await lifelogSummary.edit({draftId:id,patch:{summary:{headline:text.trim()}}})
      if(!result.ok)throw Error(result.error)
      setSaved({draftId:id,stats:result.draft.stats,body:result.draft.summary})
      setEditing(false)
    }catch(e){showToast?.(e.message,'error')}finally{setBusy(false)}
  }
  return <section className="card border-l-4 border-l-primary p-4">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="font-semibold">{title}工作摘要</h2>
      <span className="badge">{saved?.draftId?'报告草稿':saved?'归档快照':'本地线索'}</span>
      <div className="ml-auto flex gap-2">
        {saved&&!editing&&<button disabled={busy} className="btn btn-ghost btn-sm" onClick={()=>{setText(headline);setEditing(true)}}>编辑总结</button>}
        <button disabled={busy} className="btn btn-soft btn-sm" onClick={()=>act(false)}>{saved?'查看详细报告':'打开报告页'}</button>
      </div>
    </div>
    {editing?<div className="my-2 flex gap-2"><input className="input flex-1" aria-label="工作摘要" maxLength={300} value={text} onChange={e=>setText(e.target.value)}/><button disabled={busy||!text.trim()} className="btn btn-primary btn-sm" onClick={()=>act(true)}>保存草稿</button><button className="btn btn-ghost btn-sm" onClick={()=>{if(allowDiscard(dirty))setEditing(false)}}>取消</button></div>:<p className="my-2 text-sm leading-6">{headline}</p>}
    <div className="grid gap-x-6 gap-y-2 lg:grid-cols-2">{rows.map((t,i)=><div key={i} className="min-w-0 border-t border-border pt-2 text-sm">
      <div className="flex gap-3"><strong className="flex-1 truncate">{t.theme}</strong><span className="text-primary">{formatDuration(t.activeMs)}</span></div>
      <p className="truncate text-xs text-text-secondary" title={t.content}>{t.content||t.apps?.join(' · ')||'具体内容待确认'}</p>
    </div>)}</div>
  </section>
}
