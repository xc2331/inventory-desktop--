'use strict'
const assert = require('assert')
const { aggregateTasks } = require('../tasks')
const { compactReport } = require('../../electron/lifelog-ai-summary')
const piece = (id,start,end,extra={}) => ({id,start,end,sessionId:'s',windowId:id,app:'IDE',title:'project source document',...extra})
const project = {project:'Alpha',projectPath:'C:/Alpha',documentName:'app.js'}
let tasks = aggregateTasks({pieces:[piece(1,0,100,project),piece(2,100,200,{...project,app:'Browser'})],files:[{id:1,ts:50,session_id:'s',window_id:1,file_path:'C:/Alpha/app.js',file_name:'app.js',project_root:'C:/Alpha',action:'change',event_count:1},{id:2,ts:60,session_id:'s',window_id:1,file_path:'C:/Alpha/app.js',action:'change',event_count:1}],sites:[{id:3,ts:150,hwnd:2,status:'ok',page_title:'Docs',url:'https://example.com'}]})
assert.equal(tasks.length,1); assert.equal(tasks[0].activeMs,200); assert.equal(tasks[0].apps.length,2); assert.equal(tasks[0].operations.find(o=>o.action==='change').count,2); assert.equal(tasks[0].pages.length,1)
for (const [doc, apps] of [['Research paper',['PDF','Browser']],['Presentation.pptx',['PowerPoint','Browser']]]) {
 const title = doc + ' detailed title'
 const result=aggregateTasks({pieces:[piece(1,0,100,{app:apps[0],documentName:doc,filePath:'C:/docs/'+doc,title}),piece(2,100,200,{app:apps[1],documentName:doc,filePath:'C:/docs/'+doc,title})]})
 assert.equal(result.length,1); assert.equal(result[0].theme,doc)
}
tasks=aggregateTasks({pieces:[piece(1,0,100,{...project}),piece(2,50,150,{...project}),piece(3,150,200,{project:'Beta',projectPath:'C:/Beta'})]})
assert.equal(tasks.length,2); assert.equal(tasks.reduce((n,t)=>n+t.activeMs,0),200)
assert.equal(aggregateTasks({pieces:[piece(1,0,10),piece(2,10,20)]}).length,2)
assert.equal(aggregateTasks({pieces:[piece(1,0,10)]})[0].status,'unassigned')
const report={tasks}; assert.equal(compactReport(report).tasks,undefined)
const compact=compactReport(report,{includeTaskSummaries:true}); assert(!JSON.stringify(compact.tasks).includes('Alpha')); assert(!JSON.stringify(compact.tasks).includes('C:/'))
console.log('PASS tasks: development, paper, PPT, cross-app, duplicates, overlap, false merge, opt-in redaction')

const separate = aggregateTasks({pieces:[piece(1,0,100,{documentName:'same.md',title:'same.md - editor',windowId:1}),piece(2,100,200,{documentName:'same.md',title:'same.md - editor',windowId:2})]})
assert.equal(separate.length,2)
const same = aggregateTasks({pieces:[piece(1,0,100,{documentName:'same.md',title:'same.md - editor',windowId:1}),piece(2,100,200,{documentName:'same.md',title:'same.md - editor',windowId:1})]})
assert.equal(same.length,1); assert.equal(same[0].segments.length,2)
const entertainment=aggregateTasks({pieces:[piece(1,0,100,{app:'Browser',documentName:'Bilibili video',title:'Bilibili video - Browser',windowId:1}),piece(2,100,200,{app:'Browser',documentName:'Bilibili video',title:'Bilibili video - Browser',windowId:1})]})[0]
assert.equal(entertainment.kind,'activity'); assert.equal(entertainment.workConfidence,'unknown')
const aliases = aggregateTasks({pieces:[piece(1,0,100,{...project,app:'Visual Studio Code'})],files:[{id:8,ts:50,session_id:'s',window_id:1,app:'vscode',user_likely:1,file_path:'C:/Alpha/app.js',project_root:'C:/Alpha',action:'change'}]})
assert.deepEqual(aliases[0].apps,['Visual Studio Code'])
console.log('PASS same-name guard, source segments, activity classification')
