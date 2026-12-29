'use strict'
const path=require('node:path')
const {execFileSync}=require('node:child_process')
const KEY='HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const NAME='FamilyInventoryLifeLog'
function quote(value){
 if(typeof value!=='string'||!value||/["\r\n]/.test(value))throw new TypeError('Invalid startup path')
 return `"${value.replace(/(\\+)$/,'$1$1')}"`
}
function command({service,db,ui,profile,idleSeconds=180}){
 for(const p of [service,db,ui,profile])if(!path.win32.isAbsolute(p))throw Error('Absolute startup paths required')
 const idle=Number(idleSeconds)
 if(!Number.isInteger(idle)||idle<1||idle>86400)throw Error('Invalid idle threshold')
 return [service,db,ui,profile].map(quote).join(' ')+' '+idle
}
function registry(){return {
 read(){try{const out=execFileSync('reg.exe',['query',KEY,'/v',NAME],{encoding:'utf8',windowsHide:true});return out.split(/\r?\n/).map(x=>x.match(/^\s*FamilyInventoryLifeLog\s+REG_SZ\s+(.+)$/i)).find(Boolean)?.[1]?.trim()||null}catch(e){if(e.status===1)return null;throw e}},
 write(value){execFileSync('reg.exe',['add',KEY,'/v',NAME,'/t','REG_SZ','/d',value,'/f'],{windowsHide:true})},
 remove(){if(this.read())execFileSync('reg.exe',['delete',KEY,'/v',NAME,'/f'],{windowsHide:true})}
}}
function createAutoStart({backend=registry(),paths}){
 const expected=()=>command(paths())
 return {
  status(){const actual=backend.read();const target=expected();return {enabled:!!actual,needsRepair:!!actual&&actual!==target}},
  set(enabled){if(typeof enabled!=='boolean')throw Error('Expected boolean');if(enabled)backend.write(expected());else backend.remove();return this.status()}
 }
}
module.exports={createAutoStart,command}
