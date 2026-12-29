const assert=require('assert'), fs=require('fs'), path=require('path')
async function run() {
const file=path.resolve(__dirname,'../../src/components/LifeLog/reportMath.js')
const {groupDisplayTasks,dailyWork}=await import('data:text/javascript;base64,'+fs.readFileSync(file).toString('base64'))
const task=(id,path,start,end,theme='文档')=>({id,theme,projectPath:path,files:[path+'/a.docx'],segments:[{start,end}],apps:['Word'],activeMs:end-start})
const grouped=groupDisplayTasks([task('1','C:/one',0,10),task('2','C:/one',5,15),task('3','C:/two',0,5),{id:'4',theme:'文档',segments:[{start:0,end:5}]}])
assert.equal(grouped.length,3);assert.equal(grouped[0].displayMembers.length,2);assert.equal(grouped[0].activeMs,15)
const start=new Date(2026,11,1).getTime();const stats={byDay:[{date:'2026-12-01',activeMs:10000}],taskIntervals:[{id:'1',project:'甲',segments:[{start:start,end:start+6000}]},{id:'2',project:'甲',segments:[{start:start+3000,end:start+9000}]}]}
const body={workItems:[{taskIds:['1','2'],category:'开发',project:'甲'}]};const days=dailyWork(stats,body)
assert.equal(days[0].workMs,9000);assert.equal(days[0].categories['开发'],9000);assert.equal(days[0].projects['甲'],9000)
assert.equal(dailyWork({byDay:stats.byDay},body)[0].hasWorkData,false)
assert.equal(dailyWork({byDay:stats.byDay,taskIntervals:[{id:'1',segments:[]}]},body)[0].hasWorkData,false)
console.log('PASS 展示分组、同名项目隔离、重叠去重和缺失快照')

}
run().catch(e=>{console.error(e);process.exitCode=1})
