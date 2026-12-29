// 打包产物校验：确认 asar 内包含 lifelog，且解包目录里有 get-windows 原生绑定与 win-event.exe
// 运行：$env:ELECTRON_RUN_AS_NODE=1; .\node_modules\electron\dist\electron.exe lifelog\tests\verify-package.js
const fs = require('fs')
const path = require('path')

const resources = path.join(__dirname, '..', '..', 'release-v206', 'win-unpacked', 'resources')
const asar = path.join(resources, 'app.asar')
const unpacked = path.join(resources, 'app.asar.unpacked')

function list(p) {
  try { return fs.readdirSync(p) } catch (e) { return [`<error: ${e.message}>`] }
}

console.log('asar 存在:', fs.existsSync(asar))
console.log('asar 根目录:', list(asar).join(','))
console.log('asar/lifelog:', list(path.join(asar, 'lifelog')).join(','))
console.log('asar/lifelog/collectors:', list(path.join(asar, 'lifelog', 'collectors')).join(','))
console.log('asar/native:', list(path.join(asar, 'native')).join(','))

const exe = path.join(unpacked, 'native', 'win-event', 'bin', 'win-event.exe')
console.log('unpacked win-event.exe:', fs.existsSync(exe), fs.existsSync(exe) ? fs.statSync(exe).size : '-')

const gwRoot = path.join(unpacked, 'node_modules', 'get-windows')
console.log('unpacked get-windows 存在:', fs.existsSync(gwRoot))
if (fs.existsSync(gwRoot)) {
  const bdir = path.join(gwRoot, 'lib', 'binding')
  const dirs = list(bdir)
  console.log('binding 目录:', dirs.join(','))
  const target = dirs.find((d) => d.includes('win32') && d.includes('x64'))
  if (target) console.log('目标平台绑定:', list(path.join(bdir, target)).join(','))
}

// 关键验证：在打包布局下能否加载 get-windows 原生模块（asar 内 / 解包目录两种路径）
const { pathToFileURL } = require('url')
;(async () => {
  for (const [label, target] of [
    ['asar 内', path.join(asar, 'node_modules', 'get-windows', 'index.js')],
    ['解包目录', path.join(unpacked, 'node_modules', 'get-windows', 'index.js')]
  ]) {
    try {
      const gw = await import(pathToFileURL(target).href)
      const mod = gw.default || gw
      const w = mod.activeWindowSync()
      console.log(`打包布局下(${label}) get-windows 加载:`, w && w.owner ? `OK (${w.owner.name} / hwnd=${w.id})` : 'FAILED (返回 undefined)')
    } catch (e) {
      console.log(`打包布局下(${label}) get-windows 加载失败:`, e && e.message)
    }
  }
})()
