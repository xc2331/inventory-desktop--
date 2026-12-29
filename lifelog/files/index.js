'use strict'

// 文件活动与项目关联（任务08-A，独立模块，暂不接入主程序）。
//
// 职责：
//   1. 用 chokidar 监听指定项目目录（不扫全盘、不读文件正文）。
//   2. 过滤 .git / node_modules / 构建产物 / 缓存 / 临时文件。
//   3. 同一文件的连续事件在 mergeWindowMs 内合并成一条活动。
//   4. 用 Git CLI 补项目根、分支、文件变更状态。
//   5. 用“事件发生时的窗口 context”判断这条变化更像用户操作还是后台写入。
//
// 判定口径（与任务07的 confidence 语义一致：字段可信度）：
//   - 前台是编辑器/Office/PDF 且项目对得上 → userLikely=true，confidence=high
//   - 前台是终端且项目对得上 → userLikely=true，confidence=medium（用户主导，但不是“编辑”）
//   - 前台是浏览器等无关应用 → userLikely=false
//   - 短时间内同一项目大量文件变动 → 判为批量写入，userLikely=false
//   - 完全没有窗口 context → userLikely=null（不推测）
//
// 设计参考：
//   - chokidar（MIT）：文件监听事实标准，awaitWriteFinish + ignored 直接复用。
//   - ActivityWatch / DailyBee 均无文件活动采集，本项目无同类实现可复用。

const { EventEmitter } = require('events')
const fs = require('fs')
const chokidar = require('chokidar')
const {
  normalizePath,
  pathKey,
  isInside,
  rootOf,
  relativePath,
  basenameOf,
  extOf,
  isIgnoredPath
} = require('./path-rules')
const { GitProject } = require('./git-project')

const ACTION = Object.freeze({ CREATE: 'create', CHANGE: 'change', DELETE: 'delete' })
const CONFIDENCE = Object.freeze({ HIGH: 'high', MEDIUM: 'medium', LOW: 'low', UNKNOWN: 'unknown' })

// 属于“编辑类”的应用分类（来自任务07的 context.category）
const EDITOR_CATEGORIES = new Set(['coding', 'office', 'pdf'])
// 用户不在的状态（来自任务04的活动状态）：这段时间的写入判为后台
const AWAY_STATES = new Set(['idle', 'locked', 'sleep', 'paused'])

const DEFAULT_OPTIONS = {
  mergeWindowMs: 1200, // 同一文件事件合并窗口
  burstWindowMs: 4000, // 批量写入判定窗口
  burstThreshold: 6, // 窗口内同一项目超过这么多文件，判为批量
  depth: 8, // 递归深度，避免无限制扫树
  maxPending: 2000,
  awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 }
}

/**
 * 判断一条文件变化更像用户操作还是后台程序写入。
 * 纯函数，便于单测；不做任何 IO。
 *
 * 三态口径（任务08-B 校正）：
 *   - 批量写入不再直接判为“后台操作”，只降低置信度并保留三态结论；
 *   - 用户在离开（空闲/锁屏/休眠）时的写入判为后台；
 *   - 完全没有窗口上下文时返回 null，不推测。
 * @param {{ctx:object|null,activityState?:string|null,filePath:string,projectRoot:string|null,projectName:string|null,action:string,batch:boolean}} input
 * @returns {{userLikely:boolean|null,confidence:string,reason:string}}
 */
function judgeUserLikely(input) {
  const { ctx, activityState, filePath, projectRoot, projectName, batch } = input || {}

  // 用户已离开：锁屏/休眠/空闲期间的写入基本来自程序
  if (activityState && AWAY_STATES.has(activityState)) {
    return { userLikely: false, confidence: CONFIDENCE.LOW, reason: 'user-away' }
  }
  const base = ctx
    ? judgeByContext(ctx, filePath, projectRoot, projectName)
    : { userLikely: null, confidence: CONFIDENCE.LOW, reason: 'no-window-context' }

  // 批量写入只降置信度并标注原因，保留三态结论：用户批量重构/格式化也会一次改很多文件
  if (batch) return { userLikely: base.userLikely, confidence: CONFIDENCE.LOW, reason: 'batch-write' }
  return base
}

/** 仅按窗口上下文判定（不含批量与离开状态），供 judgeUserLikely 调用 */
function judgeByContext(ctx, filePath, projectRoot, projectName) {
  const rootKey = pathKey(projectRoot)
  const ctxPathKey = pathKey(ctx.projectPath)
  const fileKey = pathKey(filePath)
  const ctxFileKey = pathKey(ctx.filePath)

  // 证据强弱：同一个文件 > 同一个项目路径 > 同名项目
  let match = null
  if (ctxFileKey && fileKey && ctxFileKey === fileKey) match = 'file'
  else if (ctxPathKey && rootKey && (ctxPathKey === rootKey || isInside(ctxPathKey, rootKey))) match = 'path'
  else if (
    ctx.projectName &&
    projectName &&
    String(ctx.projectName).toLowerCase() === String(projectName).toLowerCase()
  ) {
    match = 'name'
  }

  if (!match) return { userLikely: false, confidence: CONFIDENCE.LOW, reason: 'project-mismatch' }

  const category = ctx.category || null
  if (EDITOR_CATEGORIES.has(category)) {
    return {
      userLikely: true,
      confidence: match === 'name' ? CONFIDENCE.MEDIUM : CONFIDENCE.HIGH,
      reason: match === 'file' ? 'foreground-document' : match === 'path' ? 'foreground-editor' : 'project-name-match'
    }
  }
  if (category === 'terminal') {
    return { userLikely: true, confidence: CONFIDENCE.MEDIUM, reason: 'foreground-terminal' }
  }
  return {
    userLikely: false,
    confidence: CONFIDENCE.LOW,
    reason: category === 'browsing' ? 'foreground-browser' : 'foreground-other'
  }
}

class FileActivityWatcher extends EventEmitter {
  constructor(options = {}) {
    super()
    this.roots = []
    for (const root of options.roots || []) {
      const norm = normalizePath(root)
      if (norm && !this.roots.includes(norm)) this.roots.push(norm)
    }
    this.opts = { ...DEFAULT_OPTIONS, ...options }
    this.logger = options.logger || console
    this.git = options.git || new GitProject({ logger: this.logger })
    this.chokidarFactory = options.chokidarFactory || chokidar.watch.bind(chokidar)
    // 按事件时间取上下文与活动状态（集成主程序时注入，避免用“现在”的窗口去解释“当时”的写入）
    this.contextAtFn = typeof options.contextAt === 'function' ? options.contextAt : null
    this.stateAtFn = typeof options.stateAt === 'function' ? options.stateAt : null

    this._watcher = null
    this._paused = false
    this._pending = new Map() // pathKey -> entry
    // 注意：不能叫 _events，会和 EventEmitter 内部字段重名，清空时连同监听器一起清掉
    this._rawEvents = [] // 最近被接受的原始事件，用于批量写入判定
    this._context = null // 事件发生时的窗口上下文快照
    this._stats = {
      started: false,
      activities: 0,
      ignored: 0,
      merged: 0,
      batches: 0,
      errors: 0,
      dropped: 0,
      gated: 0
    }
  }

  /** 更新当前窗口上下文（集成时由窗口样本变化驱动） */
  setContext(context) {
    this._context = context && typeof context === 'object' ? context : null
  }

  getContext() {
    return this._context
  }

  /** 暂停产出（锁屏/休眠/手动暂停）：仍保留监听，但事件直接丢弃 */
  pause(reason = 'state') {
    this._paused = true
    this._pauseReason = reason
    // 暂停瞬间还在合并中的事件也不再产出，避免恢复后冒出一条“旧活动”
    for (const entry of this._pending.values()) {
      if (entry.timer) clearTimeout(entry.timer)
    }
    this._pending.clear()
    this._rawEvents = []
  }

  resume() {
    this._paused = false
    this._pauseReason = null
  }

  async start() {
    if (this._watcher) return
    const usable = this.roots.filter((root) => {
      try {
        return fs.statSync(root).isDirectory()
      } catch (_) {
        this.logger.warn?.(`[files] 监听目录不存在，已跳过: ${root}`)
        return false
      }
    })
    if (!usable.length) throw new Error('没有可监听的目录')
    this.roots = usable

    this._watcher = this.chokidarFactory(usable, {
      ignoreInitial: true,
      persistent: true,
      depth: this.opts.depth,
      awaitWriteFinish: this.opts.awaitWriteFinish,
      ignored: (target) => this._isIgnored(target)
    })

    this._watcher.on('add', (p) => this._onRaw(ACTION.CREATE, p))
    this._watcher.on('change', (p) => this._onRaw(ACTION.CHANGE, p))
    this._watcher.on('unlink', (p) => this._onRaw(ACTION.DELETE, p))
    this._watcher.on('error', (e) => {
      this._stats.errors += 1
      this.logger.warn?.('[files] 监听异常（已忽略）:', e && e.message)
    })

    await new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      this._watcher.once('ready', finish)
      // 目录异常时 chokidar 可能永不 ready，兜底放行
      setTimeout(finish, 5000).unref?.()
    })
    this._stats.started = true
  }

  _isIgnored(target) {
    const root = rootOf(this.roots, target)
    if (!root) return true
    const ignored = isIgnoredPath(target, root)
    // chokidar 在遍历阶段就会调用这里，所以这里的计数含义是“过滤命中次数”
    if (ignored) this._stats.ignored += 1
    return ignored
  }

  _onRaw(action, target) {
    if (this._paused) {
      this._stats.gated += 1
      return
    }
    const norm = normalizePath(target)
    if (!norm) return
    const root = rootOf(this.roots, norm)
    if (!root || isIgnoredPath(norm, root)) return

    const key = pathKey(norm)
    const now = Date.now()
    this._rawEvents.push({ rootKey: pathKey(root), key, ts: now })
    if (this._rawEvents.length > 1000) this._rawEvents = this._rawEvents.slice(-500)
    let entry = this._pending.get(key)
    if (!entry) {
      if (this._pending.size >= this.opts.maxPending) {
        this._stats.dropped += 1
        return
      }
      // 事件时间取文件最后修改时间：比“事件到达时间”更贴近用户保存动作
      const eventTs = this._eventTs(norm, now)
      entry = {
        path: norm,
        root,
        count: 0,
        sawAdd: false,
        sawChange: false,
        sawUnlink: false,
        eventTs,
        firstTs: now,
        lastTs: now,
        // 按事件时间回查当时的窗口上下文，避免用切换后的窗口解释这次写入
        context: this.contextAtFn ? this.contextAtFn(eventTs) : this._context,
        activityState: this.stateAtFn ? this.stateAtFn(eventTs) : null,
        timer: null
      }
      this._pending.set(key, entry)
      entry.timer = setTimeout(() => this._flush(key), this.opts.mergeWindowMs)
      entry.timer.unref?.()
    } else {
      this._stats.merged += 1
      // 同一文件被反复写时，事件时间与上下文都更新为最新一次写入
      entry.eventTs = this._eventTs(norm, now)
      if (this.contextAtFn) entry.context = this.contextAtFn(entry.eventTs)
      if (this.stateAtFn) entry.activityState = this.stateAtFn(entry.eventTs)
    }

    entry.count += 1
    entry.lastTs = now
    if (action === ACTION.CREATE) entry.sawAdd = true
    else if (action === ACTION.CHANGE) entry.sawChange = true
    else entry.sawUnlink = true
  }

  /** 文件最后修改时间（只读元数据，不读内容）；文件已删除时退回当前时间 */
  _eventTs(target, fallback) {
    try {
      const st = fs.statSync(target)
      return st.mtimeMs || fallback
    } catch (_) {
      return fallback
    }
  }

  /** 合并后的最终动作：删除后又出现，说明是原子保存/覆盖，算修改 */
  _finalAction(entry) {
    if (entry.sawUnlink && entry.sawAdd) return ACTION.CHANGE
    if (entry.sawUnlink) return ACTION.DELETE
    if (entry.sawAdd) return ACTION.CREATE
    return ACTION.CHANGE
  }

  async _flush(key) {
    const entry = this._pending.get(key)
    if (!entry) return
    this._pending.delete(key)
    if (entry.timer) clearTimeout(entry.timer)
    // 合并窗口内被暂停：这条事件不再产出
    if (this._paused) {
      this._stats.gated += 1
      return
    }
    try {
      const activity = await this._buildActivity(entry)
      if (!activity) return
      this._stats.activities += 1
      if (activity.reason === 'batch-write') this._stats.batches += 1
      this.emit('activity', activity)
    } catch (e) {
      this._stats.errors += 1
      this.logger.warn?.('[files] 文件活动识别异常（已忽略）:', e && e.message)
    }
  }

  /**
   * 批量写入判定：看该文件事件前后 burstWindowMs 内，同一监听根变了多少个不同文件。
   * 用原始事件（而不是已产出结果），保证同一次批量里的每条活动判得一致。
   */
  _isBurst(rootKey, entryTs) {
    const from = entryTs - this.opts.burstWindowMs
    const to = entryTs + this.opts.burstWindowMs
    const files = new Set()
    for (const e of this._rawEvents) {
      if (e.rootKey === rootKey && e.ts >= from && e.ts <= to) files.add(e.key)
    }
    const size = files.size
    return { batch: size >= this.opts.burstThreshold, size }
  }

  async _buildActivity(entry) {
    const action = this._finalAction(entry)
    const gitInfo = await this.git.infoFor(entry.path)
    // 期间被 stop()：不再产出，避免退出后还有活动冒出来
    if (!this._watcher) return null
    const projectRoot = gitInfo.root || entry.root
    const projectName = basenameOf(projectRoot)
    const burst = this._isBurst(pathKey(entry.root), entry.lastTs)
    const judge = judgeUserLikely({
      ctx: entry.context,
      activityState: entry.activityState,
      filePath: entry.path,
      projectRoot,
      projectName,
      action,
      batch: burst.batch
    })

    const ctx = entry.context
    return {
      ts: entry.firstTs,
      updatedAt: entry.lastTs,
      action,
      filePath: entry.path,
      relativePath: relativePath(projectRoot, entry.path),
      fileName: basenameOf(entry.path),
      ext: extOf(entry.path),
      projectRoot,
      projectName,
      gitBranch: gitInfo.branch,
      gitDirty: gitInfo.dirty,
      app: ctx ? ctx.app || null : null,
      appCategory: ctx ? ctx.category || null : null,
      userLikely: judge.userLikely,
      confidence: judge.confidence,
      reason: judge.reason,
      eventCount: entry.count
    }
  }

  /** 立即处理所有待合并事件（测试/退出前使用） */
  async flushNow() {
    const keys = Array.from(this._pending.keys())
    await Promise.all(keys.map((key) => this._flush(key)))
  }

  async stop() {
    for (const entry of this._pending.values()) {
      if (entry.timer) clearTimeout(entry.timer)
    }
    this._pending.clear()
    if (this._watcher) {
      try {
        await this._watcher.close()
      } catch (e) {
        this.logger.warn?.('[files] 关闭监听异常（已忽略）:', e && e.message)
      }
      this._watcher = null
    }
    this._rawEvents = []
    this._paused = false
    this._pauseReason = null
    this.git.clearCache?.()
    this._stats.started = false
  }

  health() {
    return {
      ...this._stats,
      roots: this.roots.slice(),
      pending: this._pending.size,
      paused: this._paused,
      pauseReason: this._pauseReason || null,
      hasContext: Boolean(this._context)
    }
  }
}

module.exports = {
  ACTION,
  CONFIDENCE,
  FileActivityWatcher,
  judgeUserLikely
}
