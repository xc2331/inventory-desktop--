const assert=require('assert');const {normalizeWindow}=require('../collectors/window-provider');
const raw=(name,p)=>({id:1,title:'Test',owner:{name,path:p,processId:5}})
assert.equal(normalizeWindow(raw('Electron','C:\\apps\\Code.exe')).app,'Code')
assert.equal(normalizeWindow(raw('Electron','C:\\apps\\Cursor.exe')).app,'Cursor')
assert.equal(normalizeWindow(raw('Electron','C:\\apps\\electron.exe')).app,'Electron')
assert.equal(normalizeWindow(raw('Microsoft Edge','C:\\apps\\msedge.exe')).app,'Microsoft Edge')
assert.equal(normalizeWindow(raw(null,'C:\\apps\\Code.exe')).app,'Code')
console.log('PASS generic Electron name resolves distinct executables without replacing specific app names')
