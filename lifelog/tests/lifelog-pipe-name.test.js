'use strict'
const assert=require('assert')
const {execFileSync}=require('child_process')
const path=require('path')
const {pipeNameForDataDir}=require('../background/control-client')
const exe=process.argv[2]
if(!exe) throw new Error('compiled pipe-name test executable required')
for(const input of ['C:\\LifeLog\\Fixture','c:/lifelog/foo/../fixture/','C:\\Users\\张三\\Life Log','C:\\']) {
  const native=execFileSync(path.resolve(exe),[input],{encoding:'utf8',windowsHide:true}).trim()
  assert.equal(native,pipeNameForDataDir(input))
}
assert.throws(()=>pipeNameForDataDir('\\relative-to-current-drive'),/absolute/)
console.log('PASS native and JavaScript pipe names agree for normalized and Unicode paths')
