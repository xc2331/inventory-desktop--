'use strict'
const assert=require('node:assert/strict')
const {createAutoStart,command}=require('../../electron/lifelog-autostart')
let value=null
const backend={read:()=>value,write:v=>{value=v},remove:()=>{value=null}}
let dir='C:\\Program Files\\LifeLog'
const paths=()=>({service:dir+'\\lifelog-service.exe',db:'C:\\Data Files\\inventory.db',ui:dir+'\\Family Inventory.exe',profile:'C:\\User Profile',idleSeconds:180})
const service=createAutoStart({backend,paths})
assert.deepEqual(service.status(),{enabled:false,needsRepair:false})
assert.deepEqual(service.set(true),{enabled:true,needsRepair:false})
assert.match(value,/^"C:\\Program Files\\LifeLog\\lifelog-service.exe"/)
assert(value.includes('"C:\\Data Files\\inventory.db"'))
dir='D:\\Moved'
assert.equal(service.status().needsRepair,true)
assert.equal(service.set(true).needsRepair,false)
assert.deepEqual(service.set(false),{enabled:false,needsRepair:false})
assert.throws(()=>command({...paths(),service:'relative.exe'}))
assert.throws(()=>command({...paths(),ui:'C:\\bad"arg.exe'}))
console.log('PASS user-scoped startup command, move detection, repair and disable with mock registry')
