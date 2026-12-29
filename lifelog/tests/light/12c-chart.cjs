'use strict'
const fs=require('fs'),path=require('path')
const root=process.argv[2]
const lines=fs.readFileSync(path.join(root,'perf.csv'),'utf8').trim().split(/\r?\n/)
const grouped=new Map(),cpuCount=require('os').cpus().length
for(const line of lines){const [ms,name,pid,working,privateBytes,cpu]=line.split(',');if(!cpu)continue
 const t=Math.floor(Number(ms)/10000)*10000,row={name,pid,working:Number(working),private:Number(privateBytes),cpu:Number(cpu)}
 if(!grouped.has(t))grouped.set(t,[]);grouped.get(t).push(row)
}
const times=[...grouped.keys()].sort((a,b)=>a-b),points=[],previous=new Map()
for(const t of times){let work=0,priv=0,delta=0;const rows=grouped.get(t)
 for(const r of rows){work+=r.working;priv+=r.private;const p=previous.get(r.pid);if(p&&t>p.t)delta+=Math.max(0,r.cpu-p.cpu)/(t-p.t)*100000/cpuCount;previous.set(r.pid,{t,cpu:r.cpu})}
 points.push({ms:t,processes:rows.length,workingMiB:work/1048576,privateMiB:priv/1048576,cpuPercent:delta})
}
if(!points.length)throw Error('No performance samples')
fs.writeFileSync(path.join(root,'samples.json'),JSON.stringify(points,null,2))
const width=1000,height=420,pad=45,maxT=Math.max(...times,1),maxY=Math.max(...points.map(p=>p.workingMiB),1)
const line=(key,color,scale)=>`<polyline fill="none" stroke="${color}" stroke-width="2" points="${points.map(p=>`${pad+p.ms/maxT*(width-2*pad)},${height-pad-p[key]/scale*(height-2*pad)}`).join(' ')}"/>`
const maxCpu=Math.max(...points.map(p=>p.cpuPercent),0.01)
const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#f8fafc"/><text x="45" y="22" font-family="sans-serif" font-size="16">12-C resource samples, parallel development active</text><path d="M45 40V375H955" stroke="#64748b" fill="none"/>${line('workingMiB','#2563eb',maxY)}${line('privateMiB','#16a34a',maxY)}${line('cpuPercent','#e11d48',maxCpu)}<text x="50" y="395" font-family="sans-serif" font-size="13">Blue: working set, green: private memory (scale ${maxY.toFixed(1)} MiB).</text><text x="50" y="414" font-family="sans-serif" font-size="13">Red: CPU (separate scale ${maxCpu.toFixed(3)}%). Duration ${(maxT/60000).toFixed(1)} min.</text></svg>`
fs.writeFileSync(path.join(root,'memory.svg'),svg)
const max=k=>Math.max(...points.map(p=>p[k]))
const output={samples:points.length,durationMs:maxT,peakWorkingMiB:max('workingMiB'),peakPrivateMiB:max('privateMiB'),peakProcesses:max('processes'),averageCpuPercent:points.slice(1).reduce((s,p)=>s+p.cpuPercent,0)/Math.max(1,points.length-1),status:fs.existsSync(path.join(root,'result.txt'))?'completed':'incomplete',limitations:'CPU for processes beginning or ending between samples is not observed. Parallel development may affect all samples.'}
fs.writeFileSync(path.join(root,'metrics.json'),JSON.stringify(output,null,2))
