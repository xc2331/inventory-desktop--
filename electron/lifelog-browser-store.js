'use strict'

// LifeLog 浏览器记录落库（任务06）
//
// 职责边界：
//  - 只把 BrowserUrlCollector 的 record 写入 inventory.db 的独立表；
//  - 不参与采集、不改动任何既有表结构；
//  - 隐私：URL 在采集层已剥离 query/fragment，这里再叠加敏感域名黑名单；
//  - 去重：同一窗口仅在「标题 / URL / 采集状态」变化时插入一行。
//
// 数据不参与任何导出/上传：现有 sync:exportData / sync:exportCSV / HTTP API 只读 items 等业务表。

const TABLE = 'lifelog_browser_visits'

const LIMITS = {
  windowTitle: 512,
  pageTitle: 512,
  url: 2048,
  domain: 255,
  reason: 64,
  source: 32
}

function clip(value, max) {
  if (value == null) return null
  const s = String(value)
  if (!s) return null
  return s.length > max ? s.slice(0, max) : s
}

/** 敏感域名配置：支持 "example.com" 与 ".example.com" 两种写法 */
function normalizeDomains(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const item of list) {
    const d = String(item || '').trim().toLowerCase().replace(/^\.+/, '')
    if (d && d.includes('.') && !out.includes(d)) out.push(d)
  }
  return out
}

class BrowserVisitStore {
  constructor(options = {}) {
    this.getDb = options.getDb || null
    this.logger = options.logger || console
    this.sensitiveDomains = normalizeDomains(options.sensitiveDomains)
    this._ready = new WeakSet() // db 句柄 -> 表已确认存在
    this._statements = new WeakMap() // db 句柄 -> 预编译插入语句
    this._last = new Map() // hwnd -> { sig, ts }，仅内存去重
    this._stats = {
      inserted: 0,
      deduped: 0,
      sensitive: 0,
      errors: 0,
      lastError: null
    }
  }

  /** 记录一条浏览事件。永不抛出，失败只累计统计。 */
  save(record) {
    if (!record) return { inserted: false, reason: 'empty' }
    const db = typeof this.getDb === 'function' ? this.getDb() : this.getDb
    if (!db) return { inserted: false, reason: 'no-db' }
    let row
    try {
      this._ensureTable(db)
      row = this._toRow(record)
      const sig = this._signature(row)
      const key = row.hwnd || 0
      const last = this._last.get(key)
      if (last && last.sig === sig) {
        this._stats.deduped += 1
        return { inserted: false, reason: 'duplicate', status: row.status, domain: row.domain }
      }
      this._insert(db, row)
      this._last.set(key, { sig, ts: row.ts })
      this._stats.inserted += 1
      return { inserted: true, status: row.status, domain: row.domain, id: row.id }
    } catch (e) {
      this._stats.errors += 1
      this._stats.lastError = e && e.message
      this.logger.warn?.('[browser-url] 写库失败（已忽略）:', e && e.message)
      return { inserted: false, reason: 'db-error', status: row && row.status }
    }
  }

  /** 最近 N 条，供验收/排障查看（不涉及网络） */
  recent(limit = 20) {
    const db = typeof this.getDb === 'function' ? this.getDb() : this.getDb
    if (!db) return []
    try {
      this._ensureTable(db)
      return db.prepare(`SELECT * FROM ${TABLE} ORDER BY id DESC LIMIT ?`).all(Math.max(1, limit))
    } catch (e) {
      return []
    }
  }

  stats() {
    return { ...this._stats }
  }

  // ---------- 内部 ----------

  _ensureTable(db) {
    if (this._ready.has(db)) return
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        browser TEXT,
        hwnd INTEGER,
        pid INTEGER,
        window_title TEXT,
        page_title TEXT,
        url TEXT,
        domain TEXT,
        scheme TEXT,
        source TEXT,
        status TEXT,
        reason TEXT,
        private INTEGER NOT NULL DEFAULT 0,
        probe_ok INTEGER,
        probe_ms INTEGER,
        probe_via TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_lifelog_browser_ts ON ${TABLE}(ts);
      CREATE INDEX IF NOT EXISTS idx_lifelog_browser_domain ON ${TABLE}(domain);
      CREATE INDEX IF NOT EXISTS idx_lifelog_browser_hwnd ON ${TABLE}(hwnd);
    `)
    this._ready.add(db)
    this._preloadLast(db)
  }

  /** 启动后先继承库里的最后状态，避免重启应用后把同一页面重复写一遍 */
  _preloadLast(db) {
    try {
      const rows = db
        .prepare(`SELECT browser, hwnd, pid, window_title, url, status FROM ${TABLE} ORDER BY id DESC LIMIT 500`)
        .all()
      for (const r of rows) {
        const key = r.hwnd || 0
        if (this._last.has(key)) continue
        this._last.set(key, { sig: this._signature(r), ts: 0 })
      }
    } catch (e) {
      // 读不到历史只影响去重效果，不影响写入
    }
  }

  _signature(row) {
    return [row.browser, row.hwnd, row.pid, row.window_title, row.url, row.status].join('\u0001')
  }

  _insert(db, row) {
    let stmt = this._statements.get(db)
    if (!stmt) {
      stmt = db.prepare(`
        INSERT INTO ${TABLE}
          (ts, browser, hwnd, pid, window_title, page_title, url, domain, scheme, source, status, reason, private, probe_ok, probe_ms, probe_via, created_at)
        VALUES
          (@ts, @browser, @hwnd, @pid, @window_title, @page_title, @url, @domain, @scheme, @source, @status, @reason, @private, @probe_ok, @probe_ms, @probe_via, @created_at)
      `)
      this._statements.set(db, stmt)
    }
    stmt.run(row)
  }

  /** 把采集层记录整理成入库行，并在此处做最后一道隐私过滤 */
  _toRow(record) {
    const isPrivate = record.private === true
    let url = isPrivate ? null : clip(record.url, LIMITS.url)
    let domain = isPrivate ? null : clip(record.domain, LIMITS.domain)
    // 双保险：即使上层误传带参数的 URL，也不入库（配置 keepQuery 时才可能带）
    if (url) url = url.split('#')[0].split('?')[0]
    let status
    let reason = clip(record.reason, LIMITS.reason)
    if (isPrivate) {
      status = 'private-window'
    } else if (domain && this._isSensitive(domain)) {
      status = 'sensitive-domain'
      url = null
      domain = null
      reason = 'sensitive-domain'
      this._stats.sensitive += 1
    } else if (url) {
      status = 'ok'
    } else if (record.source === 'backoff' || reason === 'backoff') {
      status = 'backoff'
    } else {
      status = 'degraded'
    }
    const probe = record.probe || null
    return {
      ts: Number(record.timestamp) || Date.now(),
      browser: clip(record.browser, 32),
      hwnd: Number(record.hwnd) || null,
      pid: Number(record.pid) || null,
      window_title: clip(record.windowTitle, LIMITS.windowTitle),
      page_title: clip(record.title, LIMITS.pageTitle),
      url,
      domain,
      scheme: isPrivate ? null : clip(record.scheme, 16),
      source: clip(record.source, LIMITS.source),
      status,
      reason,
      private: isPrivate ? 1 : 0,
      probe_ok: probe && probe.ok != null ? (probe.ok ? 1 : 0) : null,
      probe_ms: probe && Number.isFinite(probe.ms) ? Math.round(probe.ms) : null,
      probe_via: probe ? clip(probe.via, 16) : null,
      created_at: Date.now()
    }
  }

  _isSensitive(domain) {
    const d = String(domain).toLowerCase()
    for (const rule of this.sensitiveDomains) {
      if (d === rule || d.endsWith('.' + rule)) return true
    }
    return false
  }
}

module.exports = { BrowserVisitStore, TABLE }
