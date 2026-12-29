'use strict'

// Git 项目识别（任务08-A，独立模块）。
//
// 只用 Git CLI 读取元数据，不读文件正文、不改仓库：
//   git -C <dir> rev-parse --show-toplevel        → 仓库根
//   git -C <root> rev-parse --abbrev-ref HEAD     → 分支
//   git -C <root> status --porcelain -- <file>    → 该文件是否在变更列表里
//
// 所有失败（没装 git、不是仓库、超时）都降级为 null，绝不抛给调用方。

const { execFile } = require('child_process')
const path = require('path')
const { normalizePath, basenameOf, relativePath } = require('./path-rules')

const ROOT_TTL_MS = 60000 // 仓库根很少变，缓存久一点
const BRANCH_TTL_MS = 15000 // 切分支要能较快反映
const STATUS_TTL_MS = 5000 // 文件变更状态变化快
const MISS_TTL_MS = 15000 // “不是 git 仓库”也要缓存，避免反复 fork

class GitProject {
  constructor(options = {}) {
    this.gitBin = options.gitBin || 'git'
    this.timeoutMs = options.timeoutMs || 2000
    this.logger = options.logger || console
    this._rootCache = new Map() // dirKey -> { root, expiresAt }
    this._branchCache = new Map() // rootKey -> { branch, expiresAt }
    this._statusCache = new Map() // fileKey|rootKey -> { dirty, expiresAt }
  }

  _exec(args, cwd) {
    return new Promise((resolve) => {
      try {
        execFile(
          this.gitBin,
          args,
          { cwd, timeout: this.timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
          (error, stdout, stderr) => {
            if (error) resolve({ ok: false, code: error.code || null, stdout: '', stderr: String(stderr || '') })
            else resolve({ ok: true, code: 0, stdout: String(stdout || ''), stderr: String(stderr || '') })
          }
        )
      } catch (e) {
        resolve({ ok: false, code: null, stdout: '', stderr: e && e.message })
      }
    })
  }

  _cacheGet(map, key) {
    const hit = map.get(key)
    if (!hit) return undefined
    if (hit.expiresAt <= Date.now()) {
      map.delete(key)
      return undefined
    }
    return hit.value
  }

  _cacheSet(map, key, value, ttl) {
    map.set(key, { value, expiresAt: Date.now() + ttl })
    if (map.size > 500) {
      const now = Date.now()
      for (const [k, v] of map) if (v.expiresAt <= now) map.delete(k)
    }
  }

  /** 目录所属仓库根；不是 git 仓库返回 null */
  async resolveRoot(dir) {
    const target = normalizePath(dir)
    if (!target) return null
    const cached = this._cacheGet(this._rootCache, target.toLowerCase())
    if (cached !== undefined) return cached

    const res = await this._exec(['-C', target, 'rev-parse', '--show-toplevel'], target)
    let root = null
    if (res.ok) {
      const line = res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0]
      root = line ? normalizePath(line) : null
    }
    this._cacheSet(this._rootCache, target.toLowerCase(), root, root ? ROOT_TTL_MS : MISS_TTL_MS)
    return root
  }

  /** 仓库当前分支；游离 HEAD 返回短哈希 */
  async branchOf(root) {
    const target = normalizePath(root)
    if (!target) return null
    const key = target.toLowerCase()
    const cached = this._cacheGet(this._branchCache, key)
    if (cached !== undefined) return cached

    const res = await this._exec(['-C', target, 'rev-parse', '--abbrev-ref', 'HEAD'], target)
    let branch = null
    if (res.ok) {
      const name = res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0]
      if (name && name !== 'HEAD') branch = name
      else {
        const short = await this._exec(['-C', target, 'rev-parse', '--short', 'HEAD'], target)
        const hash = short.ok ? short.stdout.trim() : ''
        branch = hash ? `HEAD@${hash}` : null
      }
    }
    this._cacheSet(this._branchCache, key, branch, branch ? BRANCH_TTL_MS : MISS_TTL_MS)
    return branch
  }

  /** 文件是否处于未提交变更（新增/修改/删除都算）；无法判断返回 null */
  async fileStatus(root, filePath) {
    const target = normalizePath(root)
    const file = normalizePath(filePath)
    if (!target || !file) return null
    const rel = relativePath(target, file)
    if (!rel) return null
    const key = `${target.toLowerCase()}|${rel.toLowerCase()}`
    const cached = this._cacheGet(this._statusCache, key)
    if (cached !== undefined) return cached

    const res = await this._exec(
      ['-C', target, 'status', '--porcelain', '--', rel],
      target
    )
    const dirty = res.ok ? res.stdout.trim().length > 0 : null
    this._cacheSet(this._statusCache, key, dirty, STATUS_TTL_MS)
    return dirty
  }

  /**
   * 一次拿全：仓库根、分支、文件变更状态。
   * @returns {Promise<{root:string|null,branch:string|null,dirty:boolean|null,repoName:string|null}>}
   */
  async infoFor(filePath) {
    const file = normalizePath(filePath)
    if (!file) return { root: null, branch: null, dirty: null, repoName: null }
    const root = await this.resolveRoot(path.dirname(file))
    if (!root) return { root: null, branch: null, dirty: null, repoName: null }
    const [branch, dirty] = await Promise.all([this.branchOf(root), this.fileStatus(root, filePath)])
    return { root, branch, dirty, repoName: basenameOf(root) }
  }

  clearCache() {
    this._rootCache.clear()
    this._branchCache.clear()
    this._statusCache.clear()
  }
}

module.exports = { GitProject }
