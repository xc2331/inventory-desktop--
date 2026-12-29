'use strict'
const assert = require('assert')
const { BrowserUrlCollector } = require('../browser/url-collector')

async function main() {
  let finishStart
  const client = {
    start: () => new Promise(resolve => { finishStart = resolve }),
    stop: async () => ({ ok: true }),
    health: () => ({ running: false })
  }
  const collector = new BrowserUrlCollector({ client })
  const starting = collector.start()
  await collector.stop()
  finishStart()
  await starting
  assert.equal(collector.health().started, false)
  assert.equal(collector._timer, null)
  console.log('PASS disabling browser during startup does not restart its timer')
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
