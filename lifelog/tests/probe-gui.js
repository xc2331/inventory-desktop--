// GUI 探针：确认当前会话能否真正启动 Electron 窗口（不是 ELECTRON_RUN_AS_NODE 模式）
// 运行：.\node_modules\electron\dist\electron.exe lifelog\tests\probe-gui.js
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const path = require('path')

const out = path.join(__dirname, 'logs', '_gui-probe.out')
fs.mkdirSync(path.dirname(out), { recursive: true })
const lines = []
const log = (...a) => { lines.push(a.join(' ')); fs.writeFileSync(out, lines.join('\n') + '\n') }

log('boot', process.versions.electron, process.versions.node, 'RUN_AS_NODE=', Boolean(process.env.ELECTRON_RUN_AS_NODE))

app.whenReady().then(async () => {
  log('ready')
  const win = new BrowserWindow({ width: 420, height: 260, show: true, title: 'lifelog gui probe' })
  await win.loadURL('data:text/html,<h1>LIFELOG GUI PROBE</h1>')
  win.on('show', () => log('window shown'))
  setTimeout(() => {
    log('window visible=', win.isVisible(), 'focused=', win.isFocused())
    win.close()
    app.quit()
  }, 2500)
})

app.on('will-quit', () => log('will-quit'))
app.on('quit', () => log('quit'))
process.on('exit', (c) => log('process exit', c))
