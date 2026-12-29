'use strict'

// 标题解析纯函数层：只做字符串推断，不访问文件系统、不调用系统接口。
//
// 设计参考（仅参考思路，未复制代码）：
//  - DailyBee `packages/tracker/src/title.ts`（AGPL-3.0-only）：先去应用后缀、再按分隔符拆标题；
//    该仓库为 AGPL，按本仓库 SOURCE_MAP 的结论不做任何代码搬运。
//  - ActivityWatch `aw-watcher-window`（MPL-2.0）：只记录 app + title 两个字段，精确上下文依赖
//    各编辑器自己的 watcher 扩展（如 aw-watcher-vscode），因此标题解析结果必须带置信度。
//
// 口径：绝对路径只有在标题里原样出现时才返回；绝不根据项目名拼路径。

const path = require('path')

// Windows 应用常用的“文档 - 应用名”分隔符
const SEPARATORS = [' - ', ' — ', ' – ', ' | ', ' · ']

// 无扩展名但确实是文件的常见名字
const EXTENSIONLESS_FILES = new Set([
  'makefile',
  'dockerfile',
  'jenkinsfile',
  'procfile',
  'gemfile',
  'rakefile',
  'vagrantfile',
  'cmakelists.txt',
  'license',
  'licence',
  'readme',
  'changelog',
  'authors',
  'notice'
])

// 不是文档/项目的占位标题（去后缀后仍为空或这些值）
const PLACEHOLDER_TITLES = new Set([
  '无标题',
  'untitled',
  '新建标签页',
  'new tab',
  '新标签页',
  '开始',
  'start',
  '欢迎',
  'welcome',
  '搜索',
  'search',
  '设置',
  'settings'
])

// 资源管理器的虚拟位置，不是磁盘目录
const EXPLORER_VIRTUAL = new Set([
  '此电脑',
  'this pc',
  '网络',
  'network',
  '回收站',
  'recycle bin',
  '快速访问',
  'quick access',
  '主文件夹',
  'home'
])

/** 去掉零宽字符并 trim；空串返回 null */
function strOrNull(v) {
  if (typeof v !== 'string') return null
  const t = v.replace(/[\u200b\ufeff]/g, '').trim()
  return t.length ? t : null
}

/** 去掉标题里不影响含义的尾部标记，如 “(64-bit)” */
function cleanTitle(title) {
  const t = strOrNull(title)
  if (!t) return null
  return t.replace(/\s*\((?:32|64)-bit\)\s*$/i, '').trim()
}

/**
 * 去掉窗口标题末尾的 “ - 应用名”。大小写不敏感；整串等于应用名时返回空串。
 * @param {string} title
 * @param {string[]} suffixes 应用名，如 ['Visual Studio Code']
 * @returns {string|null} 去后缀后的文本；输入无效返回 null
 */
function stripSuffix(title, suffixes = []) {
  let t = cleanTitle(title)
  if (!t) return null
  const list = suffixes.filter((s) => typeof s === 'string' && s.trim()).slice().sort((a, b) => b.length - a.length)
  const lower = t.toLowerCase()
  for (const suffix of list) {
    if (lower === suffix.toLowerCase()) return ''
    for (const sep of SEPARATORS) {
      const full = sep + suffix
      if (lower.endsWith(full.toLowerCase())) {
        t = t.slice(0, t.length - full.length).trim()
        return t
      }
    }
  }
  return t
}

/** 标题是否以某个应用名结尾（用于只有标题、没有进程信息时的兜底） */
function endsWithSuffix(title, suffixes = []) {
  const t = cleanTitle(title)
  if (!t) return false
  const lower = t.toLowerCase()
  return suffixes.some((suffix) => SEPARATORS.some((sep) => lower.endsWith((sep + suffix).toLowerCase())))
}

/** 按 “ - ” / “ — ” / “ – ” 拆分（两侧必须有空格，避免拆坏 CSS 选择器之类的名字） */
function splitSegments(text) {
  const t = strOrNull(text)
  if (!t) return []
  return t
    .split(/ [-–—] /)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 是否像文件名：有扩展名、点开头，或属于常见无扩展名文件 */
function looksLikeFileName(text) {
  const t = strOrNull(text)
  if (!t) return false
  if (t.startsWith('.') && t.length > 1) return true
  if (EXTENSIONLESS_FILES.has(t.toLowerCase())) return true
  return /^[^\\/:*?"<>|]+\.[A-Za-z0-9]{1,8}$/.test(t)
}

/** 去掉 VS Code 等编辑器的“未保存”圆点 */
function stripDirtyMarker(text) {
  const t = strOrNull(text)
  if (!t) return null
  return t.replace(/^[●•·*]\s+/, '').trim() || null
}

/**
 * 从文本中提取 Windows 绝对路径。只认标题里原样出现的路径：
 *  - 整段就是路径（去掉应用后缀之后）
 *  - 引号/括号包裹的路径
 * 相对路径、POSIX 路径（WSL）一律不返回。
 * @returns {string|null}
 */
function extractAbsolutePath(text) {
  const t = strOrNull(text)
  if (!t) return null
  const direct = t.match(/^(?:[A-Za-z]:\\|\\\\)[^<>:"|?*\r\n]*$/)
  if (direct) return trimPath(direct[0])
  const quoted = t.match(/[("'[]((?:[A-Za-z]:\\|\\\\)[^<>"|?*\r\n)"'\]]+)[)"'\]]/)
  if (quoted) return trimPath(quoted[1])
  return null
}

/** 去掉路径尾部的空白与分隔符（保留根路径的 C:\） */
function trimPath(p) {
  if (!p) return null
  let t = p.trim()
  t = t.replace(/\s+$/g, '')
  while (t.length > 3 && /[\\/]$/.test(t)) t = t.slice(0, -1)
  return t.length >= 3 ? t : null
}

/** Windows 路径取文件名；根路径返回 null */
function basenameOf(p) {
  const t = strOrNull(p)
  if (!t) return null
  const noTrail = t.replace(/[\\/]+$/, '')
  const b = path.win32.basename(noTrail)
  return b && b !== noTrail ? b : null
}

/** 占位标题：没有实际文档/项目信息 */
function isPlaceholderTitle(text) {
  const t = strOrNull(text)
  if (!t) return true
  if (PLACEHOLDER_TITLES.has(t.toLowerCase())) return true
  return /^(new tab|新标签页|untitled|无标题)\s*[（(]?\d*[)）]?$/i.test(t)
}

/** 资源管理器虚拟位置（此电脑 / 网络 / 回收站…） */
function isExplorerVirtual(text) {
  const t = strOrNull(text)
  return t ? EXPLORER_VIRTUAL.has(t.toLowerCase()) : false
}

/** 去掉“管理员: ”前缀 */
function stripAdminPrefix(text) {
  const t = strOrNull(text)
  if (!t) return null
  return t.replace(/^(?:管理员|administrator)\s*[:：]\s*/i, '').trim() || null
}

/** 去掉 Office 标题里的状态标记（只读/兼容模式/受保护的视图…） */
function stripOfficeMarkers(text) {
  const t = strOrNull(text)
  if (!t) return null
  return (
    t
      .replace(/\s*\[(?:兼容模式|只读|共享|受保护的视图|compatibility mode|read-only|shared|protected view)\]\s*/gi, ' ')
      .replace(/\s*[-–—]\s*(?:只读|read-only)\s*$/i, '')
      .replace(/\s{2,}/g, ' ')
      .trim() || null
  )
}

module.exports = {
  SEPARATORS,
  strOrNull,
  cleanTitle,
  stripSuffix,
  endsWithSuffix,
  splitSegments,
  looksLikeFileName,
  stripDirtyMarker,
  extractAbsolutePath,
  trimPath,
  basenameOf,
  isPlaceholderTitle,
  isExplorerVirtual,
  stripAdminPrefix,
  stripOfficeMarkers
}
