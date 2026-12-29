'use strict'
const KINDS=['day','week','month']
const crypto=require('node:crypto')
const defaults=()=>Object.fromEntries(KINDS.map(kind=>[kind,{enabled:false,time:'09:00'}]))
function normalize(input={}){
 const out=defaults()
 for(const kind of KINDS){const x=input[kind]||{};out[kind]={enabled:x.enabled===true,time:/^([01]\d|2[0-3]):[0-5]\d$/.test(x.time||'')?x.time:'09:00'}}
 return out
}
function due(now,config){
 const today=new Date(now),schedule=normalize(config),result=[]
 if(!Number.isFinite(today.getTime()))throw Error('Invalid clock')
 for(const kind of KINDS){
  const item=schedule[kind];if(!item.enabled)continue
  const trigger=new Date(today);trigger.setHours(...item.time.split(':').map(Number),0,0)
  if(trigger.getTime()>now)trigger.setDate(trigger.getDate()-1)
  if(kind==='week')trigger.setDate(trigger.getDate()-((trigger.getDay()+6)%7))
  if(kind==='month')trigger.setDate(1)
  const anchor=new Date(trigger);anchor.setDate(anchor.getDate()-1);anchor.setHours(12,0,0,0)
  const id=kind==='day'?`${anchor.getFullYear()}-${anchor.getMonth()+1}-${anchor.getDate()}`:kind==='month'?`${anchor.getFullYear()}-${anchor.getMonth()+1}`:`${trigger.getFullYear()}-${trigger.getMonth()+1}-${trigger.getDate()}`
  result.push({kind,anchor:anchor.getTime(),key:`${kind}:${id}`,scheduledAt:trigger.getTime()})
 }
 return result
}
function fingerprint(provider){
 if(!provider||!provider.id||!provider.baseUrl||!provider.model)return ''
 return crypto.createHash('sha256').update(JSON.stringify([provider.id,provider.baseUrl,provider.model,provider.key||''])).digest('hex')
}
function settingsOf(settings={}){
 const raw=settings.lifelogAutoReport||{},provider=(settings.aiProviders||[]).find(p=>p.id===raw.providerId)
 const signature=fingerprint(provider)
 return {schedule:normalize(raw.schedule),providerId:String(raw.providerId||''),authorized:!!signature&&raw.authorizationFingerprint===signature,signature,provider}
}
function next(now,kind,time){
 const date=new Date(now),[h,m]=time.split(':').map(Number);date.setHours(h,m,0,0)
 for(let i=0;i<370;i++){
  if(date.getTime()>now&&(kind==='day'||kind==='week'&&date.getDay()===1||kind==='month'&&date.getDate()===1))return date.getTime()
  date.setDate(date.getDate()+1)
 }
 return null
}
module.exports={defaults,normalize,due,next,fingerprint,settingsOf}
