'use strict'

// The Git channel is derived from file events; it is not an independent watcher.
function readStats(db, table, timeColumn, from, condition = '1=1') {
  if (!db) return { count: 0, lastAt: null, error: 'database unavailable' }
  try {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
    if (!exists) return { count: 0, lastAt: null, missing: true }
    return db.prepare(`SELECT SUM(CASE WHEN ${timeColumn} >= ? THEN 1 ELSE 0 END) AS count, MAX(${timeColumn}) AS lastAt FROM ${table} WHERE ${condition}`).get(from)
  } catch (e) { return { count: 0, lastAt: null, error: e.message } }
}

function channel(enabled, running, stats, error, paused) {
  const count = Number(stats.count) || 0
  return {
    status: !enabled ? 'disabled' : error || stats.error || !running ? 'error' : paused ? 'paused' : count ? 'running' : 'empty',
    count, lastAt: stats.lastAt || null, error: error || stats.error || null
  }
}

function collectionStatus({ db, health, browser, browserEnabled, roots, paused, now = Date.now(), gitAvailable = true }) {
  const date = new Date(now)
  const today = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const windowStats = readStats(db, 'lifelog_window_events', 'last_seen_at', today)
  const browserStats = readStats(db, 'lifelog_browser_visits', 'ts', today)
  const fileStats = readStats(db, 'lifelog_file_activities', 'ts', today)
  const gitStats = readStats(db, 'lifelog_file_activities', 'ts', today, '(git_branch IS NOT NULL OR git_dirty IS NOT NULL)')
  const wh = health && health.collector
  const fh = health && health.files
  const bh = browser && browser.health()
  const fileEnabled = roots.length > 0
  const fileRunning = Boolean(fh && fh.started)
  const windowRunning = Boolean(wh && wh.ok)
  const browserRunning = Boolean(bh && bh.started && bh.client && bh.client.running)
  const fileError = fh && fh.errors ? 'file watcher reported an error' : null
  return {
    window: channel(true, windowRunning, windowStats, null, paused),
    browser: channel(browserEnabled, browserRunning, browserStats, bh && bh.failureStreak > 0 ? 'browser probe failed; retrying' : null, paused),
    files: channel(fileEnabled, fileRunning, fileStats, fileError, paused),
    git: { ...channel(fileEnabled, fileRunning && gitAvailable, gitStats, !gitAvailable && fileEnabled ? 'Git executable unavailable' : fileError, paused), derived: true }
  }
}
module.exports = { collectionStatus, readStats }
