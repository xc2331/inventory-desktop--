'use strict'
// Capture only the explicitly identified isolated RC1 test window; no desktop fallback.
const { spawn } = require('child_process')
const path = require('path')
const http = require('http')
const assert = require('assert')
const root = path.resolve('release-3.0.0-light-rc1/win-unpacked')
const archive = path.join(root, 'resources/app.asar')
const { VisionService, normalizeConfig } = require(path.join(archive, 'lifelog/vision'))
const { chatCompletion } = require(path.join(archive, 'electron/ai-service'))
const hwnd = Number(process.argv[2]), pid = Number(process.argv[3])
if (!hwnd || !pid) throw Error('Explicit isolated window ID and process ID required')
function helper(arg, bytes) {
  return new Promise((resolve, reject) => {
    const p = spawn(path.join(root, 'lifelog-service.exe'), [arg], { windowsHide: true })
    const out = []; p.stdout.on('data', b => out.push(b)); p.on('error', reject)
    p.on('close', code => code ? reject(Error(`${arg} returned ${code}`)) : resolve(Buffer.concat(out)))
    p.stdin.end(bytes)
  })
}
;(async () => {
  const captured = await helper('--capture', JSON.stringify({ hwnd, pid, title: '家庭物资管家', idleMs: 180000 }))
  const index = captured.indexOf(10); assert(index > 0)
  const jpeg = await helper('--decode', captured.subarray(index + 1))
  assert(jpeg.length > 100 && jpeg[0] === 0xff && jpeg[1] === 0xd8)
  let calls = 0
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', b => body += b); req.on('end', () => {
      assert(body.includes('data:image/jpeg;base64,')); calls++
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ theme: '演示：库存管理', content: '查看隔离测试库存界面', action: '查看', confidence: 'medium' }) } }] }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const provider = { id: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'mock', key: 'fixture' }
    const cfg = normalizeConfig({ enabled: true, uploadAuthorized: true, mode: 'visual', visualProviderId: 'fixture' })
    const vision = new VisionService({ getSettings: () => ({ aiProviders: [provider], lifelogVision: cfg }) })
    const result = await vision.recognize(jpeg, cfg, async (p, messages) => {
      const answer = await chatCompletion({ provider: p, messages, timeoutMs: 5000 }); assert(answer.ok); return answer.text
    }, () => true)
    assert.equal(calls, 1); assert.equal(result.theme, '演示：库存管理')
    console.log(JSON.stringify({ result: 'PASS', capture: 'isolated RC1 window', jpegBytes: jpeg.length, mockCalls: calls, theme: result.theme, note: 'direct helper invocation; scheduler and persistence not tested' }))
  } finally { jpeg.fill(0); server.closeAllConnections?.(); server.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
