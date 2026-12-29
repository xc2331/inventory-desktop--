'use strict'
const crypto=require('crypto')
const SCHEMA=`CREATE TABLE IF NOT EXISTS lifelog_manual_activities (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
 category TEXT NOT NULL, project TEXT NOT NULL, content TEXT NOT NULL, notes TEXT NOT NULL,
 overlap_policy TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
); CREATE INDEX IF NOT EXISTS idx_lifelog_manual_time ON lifelog_manual_activities(start_at,end_at);`
const text=(x,n)=>String(x||'').trim().slice(0,n)
function normalize(input){
 const title=text(input.title,200),start=Number(input.start),end=Number(input.end),policy=input.overlapPolicy
 if(!title||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start)throw Error('请输入活动名称及有效起止时间')
 if(!['exclude-computer','exclude-manual'].includes(policy))throw Error('请选择重叠时段的处理方式')
 return {title,start,end,category:text(input.category,100),project:text(input.project,200),content:text(input.content,2000),notes:text(input.notes,2000),policy}
}
class ManualActivityStore{
 constructor(db,now=Date.now){this.db=db;this.now=now;db.exec(SCHEMA)}
 list(from,to){if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to)throw Error('Invalid range');return this.db.prepare('SELECT * FROM lifelog_manual_activities WHERE start_at < ? AND end_at > ? ORDER BY start_at,id').all(to,from)}
 save(input){const a=normalize(input),now=this.now(),id=input.id?String(input.id):crypto.randomUUID()
  if(input.id){const changed=this.db.prepare('UPDATE lifelog_manual_activities SET title=?,start_at=?,end_at=?,category=?,project=?,content=?,notes=?,overlap_policy=?,updated_at=? WHERE id=?').run(a.title,a.start,a.end,a.category,a.project,a.content,a.notes,a.policy,now,id).changes;if(!changed)throw Error('活动不存在')}
  else this.db.prepare('INSERT INTO lifelog_manual_activities VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,a.title,a.start,a.end,a.category,a.project,a.content,a.notes,a.policy,now,now)
  return id
 }
 remove(id){return this.db.prepare('DELETE FROM lifelog_manual_activities WHERE id=?').run(String(id)).changes>0}
}
module.exports={ManualActivityStore,normalize}
