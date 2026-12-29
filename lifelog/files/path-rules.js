'use strict'

// 文件活动过滤与路径工具（任务08-A，独立模块）。
//
// 原则：
//   - 纯字符串判断，不访问磁盘、不读文件正文。
//   - 过滤只看“监听根之内的相对路径段”，所以把根放在 Temp 目录下也能正常工作。
//   - 只过滤高置信的构建产物/依赖/缓存/临时文件，避免误伤用户真实源码。

const path = require('path')

const IS_WINDOWS = process.platform === 'win32'

// 任意层级命中即忽略的目录名（依赖、版本库、构建产物、IDE/缓存）
const IGNORED_DIR_NAMES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'bower_components',
  'dist',
  'build',
  'out',
  'output',
  'coverage',
  'release',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.parcel-cache',
  '.turbo',
  '.vite',
  '.cache',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.venv',
  'venv',
  'target',
  'obj',
  '.gradle',
  '.idea',
  '.vs'
])

// 目录名规则（前缀类构建产物，如 release-v206）
const IGNORED_DIR_RES = [/^release-[\w.-]+$/i]

// 文件名规则：临时文件、编辑器中间文件、系统垃圾、程序日志
const IGNORED_FILE_RES = [
  /^~\$/, // Office 锁文件 ~$文档.docx
  /^\.ds_store$/i,
  /^thumbs\.db$/i,
  /^desktop\.ini$/i,
  /\.(tmp|temp)$/i,
  /\.(swp|swo|swx)$/i,
  /~$/, // vim/编辑器备份
  /\.(log|log\.\d+)$/i,
  /\.(pid|lck)$/i,
  /\.(crdownload|part|partial)$/i,
  /\.(pyc|pyo|class)$/i,
  /\.(tsbuildinfo|eslintcache)$/i,
  /\.(orig|rej)$/i,
  /^\.eslintcache$/i
]

/** 统一分隔符为反斜杠、合并重复分隔符、去尾部反斜杠；保留 UNC 前缀 */
function normalizePath(input) {
  if (!input) return null
  let s = String(input).trim()
  if (!s) return null
  s = s.replace(/\//g, '\\')
  const isUnc = s.startsWith('\\\\')
  s = s.replace(/\\{2,}/g, '\\')
  if (isUnc && !s.startsWith('\\\\')) s = '\\' + s
  if (s.length > 3 && s.endsWith('\\')) s = s.replace(/\\+$/, '')
  return s || null
}

/** 比较用的键：Windows 不区分大小写 */
function pathKey(input) {
  const norm = normalizePath(input)
  if (!norm) return null
  return IS_WINDOWS ? norm.toLowerCase() : norm
}

/** child 是否在 parent 之内（含相等） */
function isInside(parent, child) {
  const p = pathKey(parent)
  const c = pathKey(child)
  if (!p || !c) return false
  if (c === p) return true
  const prefix = p.endsWith('\\') ? p : p + '\\'
  return c.startsWith(prefix)
}

/** 从监听根列表里找出包含该路径的根（最长匹配优先） */
function rootOf(roots, target) {
  const targetKey = pathKey(target)
  if (!targetKey) return null
  let best = null
  for (const root of roots || []) {
    const key = pathKey(root)
    if (!key) continue
    if (targetKey === key || targetKey.startsWith(key + '\\')) {
      if (!best || key.length > pathKey(best).length) best = root
    }
  }
  return best
}

/** 相对监听根的路径（返回原始大小写，分隔符统一为反斜杠） */
function relativePath(root, target) {
  const norm = normalizePath(target)
  if (!norm) return null
  if (!root) return norm
  const rel = path.relative(normalizePath(root), norm)
  return normalizePath(rel) || null
}

function basenameOf(input) {
  const norm = normalizePath(input)
  if (!norm) return null
  const parts = norm.split('\\').filter(Boolean)
  return parts.length ? parts[parts.length - 1] : null
}

/** 小写扩展名（含点），无扩展名返回 null */
function extOf(input) {
  const base = basenameOf(input)
  if (!base) return null
  const idx = base.lastIndexOf('.')
  if (idx <= 0 || idx === base.length - 1) return null
  return base.slice(idx).toLowerCase()
}

function isIgnoredDirName(name) {
  if (!name) return false
  if (IGNORED_DIR_NAMES.has(name)) return true
  return IGNORED_DIR_RES.some((re) => re.test(name))
}

function isIgnoredFileName(name) {
  if (!name) return false
  return IGNORED_FILE_RES.some((re) => re.test(name))
}

/**
 * 是否忽略该路径。只检查相对 root 的路径段，
 * 因此 root 本身位于 Temp / cache 目录时不会被整棵树误杀。
 * @param {string} target 绝对路径
 * @param {string} root 监听根（必填，缺省则按全路径判断）
 */
function isIgnoredPath(target, root) {
  const norm = normalizePath(target)
  if (!norm) return true
  const rel = root ? relativePath(root, norm) : norm
  const segments = String(rel || '').split('\\').filter(Boolean)
  if (!segments.length) return false
  const fileName = segments[segments.length - 1]
  if (isIgnoredFileName(fileName)) return true
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (isIgnoredDirName(segments[i])) return true
  }
  return false
}

module.exports = {
  IGNORED_DIR_NAMES,
  IGNORED_FILE_RES,
  normalizePath,
  pathKey,
  isInside,
  rootOf,
  relativePath,
  basenameOf,
  extOf,
  isIgnoredDirName,
  isIgnoredFileName,
  isIgnoredPath
}
