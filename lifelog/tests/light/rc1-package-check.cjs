'use strict'
// Exercise the frozen packaged code without opening a window or accessing user data.
const path = require('path')
const http = require('http')
const assert = require('assert')
const { performance } = require('perf_hooks')
const archive = path.resolve('release-3.0.0-light-rc1/win-unpacked/resources/app.asar')
const { VisionService, normalizeConfig } = require(path.join(archive, 'lifelog/vision'))
const { chatCompletion } = require(path.join(archive, 'electron/ai-service'))

;(async () => {
  let count = 0, notify
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      count++
      if (count > 3) { notify?.(); return }
      const content = ['screen OCR text', 'visible code', JSON.stringify({ theme: 'stock filter', content: 'review condition', action: 'reading', confidence: 'medium' })][count - 1]
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content } }] }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const provider = { id: 'local', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'mock', key: 'fixture' }
    const cfg = normalizeConfig({ enabled: true, uploadAuthorized: true, mode: 'combined', ocrEnabled: true, ocrProviderId: 'local', visualProviderId: 'local', textProviderId: 'local' })
    const vision = new VisionService({ getSettings: () => ({ aiProviders: [provider], lifelogVision: cfg }) })
    const result = await vision.recognize(Buffer.from('test-only-placeholder'), cfg, async (p, messages) => {
      const r = await chatCompletion({ provider: p, messages, timeoutMs: 5000 })
      assert(r.ok)
      return r.text
    }, () => true)
    assert.equal(result.theme, 'stock filter')
    assert.equal(count, 3)
    const timings = []
    for (let i = 0; i < 10; i++) {
      const received = new Promise(resolve => { notify = resolve })
      const controller = new AbortController()
      const request = chatCompletion({ provider, messages: [{ role: 'user', content: 'fixture' }], signal: controller.signal })
      await received
      const start = performance.now()
      controller.abort()
      const cancelled = await request
      timings.push(performance.now() - start)
      assert(cancelled.cancelled && !cancelled.retryable)
    }
    console.log(JSON.stringify({ result: 'PASS', packaged: true, mode: 'OCR+vision+text', placeholderBytes: true, calls: count, aborts: timings.length, maxAbortMs: Math.max(...timings) }))
  } finally { server.closeAllConnections?.(); server.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
