'use strict'

const WAIT_MS = 120000
const norm = (value) => String(value || '').trim().toLowerCase()
function dayStart(now) { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
class VisionScheduler {
  constructor({ waitMs = WAIT_MS } = {}) { this.waitMs = waitMs; this.current = null }
  reset() { this.current = null }
  observe(sample, now, config, history) {
    const app = norm(sample?.app)
    const context = sample?.context || {}
    const project = norm(context.projectPath || context.projectName || sample?.projectPath)
    const blocked = (config.blacklist || []).some(x => norm(x) && app.includes(norm(x)))
    if (!config.enabled || !config.uploadAuthorized || sample?.state !== 'active' || !sample?.windowId || !Number.isInteger(sample?.pid) || sample.pid <= 0 || !app || blocked || /incognito|inprivate|无痕|隐私浏览/i.test(sample.title || '')) {
      this.reset(); return false
    }
    const key = `${app}\u0000${project}`
    if (!this.current || this.current.key !== key) this.current = { key, since: now }
    if (now - this.current.since < this.waitMs || history.count >= config.dailyLimit) return false
    // Project-specific capture is only permitted after the project has stayed foreground.
    const last = history.lastByKey(key)
    return !last || now - last >= config.intervalMinutes * 60000
  }
}
module.exports = { VisionScheduler, dayStart, norm }
