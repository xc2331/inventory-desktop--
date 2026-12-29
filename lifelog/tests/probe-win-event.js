// 开发期探针：单独验证 win-event.exe 的 JSONL 协议（握手/心跳/ping/shutdown）
// 运行：node lifelog/tests/probe-win-event.js [秒数]
const { spawn } = require('child_process')
const path = require('path')
const readline = require('readline')

const exe = path.join(__dirname, '..', '..', 'native', 'win-event', 'bin', 'win-event.exe')
const seconds = Number(process.argv[2] || 8)

const child = spawn(exe, ['--verbose'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
const t0 = Date.now()
function log(...a) { console.log(`[+${((Date.now() - t0) / 1000).toFixed(2)}s]`, ...a) }

readline.createInterface({ input: child.stdout }).on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch (e) { log('BAD JSON', line); return }
  log('stdout', JSON.stringify(msg))
})
readline.createInterface({ input: child.stderr }).on('line', (l) => log('stderr', l))
child.on('exit', (code, sig) => log('EXIT', code, sig))

setTimeout(() => child.stdin.write(JSON.stringify({ cmd: 'ping', n: 1 }) + '\n'), 1000)
setTimeout(() => child.stdin.write(JSON.stringify({ cmd: 'ping', n: 2 }) + '\n'), 3000)
setTimeout(() => child.stdin.write('not-json\n'), 3500)
setTimeout(() => {
  log('send shutdown')
  child.stdin.write(JSON.stringify({ cmd: 'shutdown' }) + '\n')
}, seconds * 1000)
setTimeout(() => { log('force kill (unref)'); child.kill(); process.exit(0) }, seconds * 1000 + 3000)
