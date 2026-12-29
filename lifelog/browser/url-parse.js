'use strict'

// 浏览器 URL 纯函数层：不碰任何系统接口，便于单测与复用。
//
// 设计口径（任务05）：
//  - 只接受“地址栏里确实是 URL”的文本；用户正在输入搜索词时一律判为非 URL（不猜测）。
//  - 默认丢弃 query 与 fragment（隐私优先），需要时显式打开 keepQuery。
//  - 隐私窗口（InPrivate / 无痕 / 隐私浏览）不记录 URL，只保留窗口标题。
//  - 浏览器内部页面（edge:// chrome:// about: 等）不产出 URL，因为对用户没有意义。

const BROWSER_MODULES = {
  msedge: 'edge',
  chrome: 'chrome',
  brave: 'brave',
  firefox: 'firefox',
  vivaldi: 'vivaldi',
  opera: 'opera',
  chromium: 'chromium'
}

// 进程描述名（任务管理器/窗口所有者名）兜底，仅在拿不到 exePath 时使用
const APP_NAME_ALIASES = {
  msedge: 'edge',
  'microsoft edge': 'edge',
  chrome: 'chrome',
  'google chrome': 'chrome',
  firefox: 'firefox',
  'mozilla firefox': 'firefox',
  brave: 'brave',
  'brave browser': 'brave',
  vivaldi: 'vivaldi',
  opera: 'opera',
  chromium: 'chromium'
}

// 浏览器自身的界面页，不是用户访问的网站
const INTERNAL_SCHEMES = ['about:', 'chrome:', 'edge:', 'brave:', 'vivaldi:', 'opera:', 'arc:', 'view-source:', 'devtools:']

const PRIVATE_TITLE_MARKERS = [
  'inprivate',
  'incognito',
  'private browsing',
  '隐私浏览',
  '无痕',
  '私密浏览'
]

function trimInput(raw) {
  if (typeof raw !== 'string') return ''
  return raw.replace(/^[\s\u200b]+|[\s\u200b]+$/g, '')
}

/** 地址栏文本是否像 URL（与原生侧 LooksLikeUrl 同一套规则，避免两边判不一致） */
function looksLikeUrl(raw) {
  const s = trimInput(raw)
  if (!s) return false
  if (/\s/.test(s)) return false // 有空格 → 用户在输入搜索词
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return true
  const lower = s.toLowerCase()
  for (const scheme of INTERNAL_SCHEMES) {
    if (lower.length > scheme.length && lower.startsWith(scheme)) return true
  }
  // 无协议：要求 host 像域名（含点）或是 localhost，可带端口
  const hostPort = s.split(/[/?#]/)[0]
  if (!hostPort) return false
  const colon = hostPort.lastIndexOf(':')
  const host = colon === -1 ? hostPort : hostPort.slice(0, colon)
  if (colon !== -1) {
    const port = hostPort.slice(colon + 1)
    if (!/^\d+$/.test(port)) return false
  }
  if (host === 'localhost') return true
  if (!host.includes('.')) return false
  if (!/^[A-Za-z0-9._%-]+$/.test(host)) return false
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return false
  return true
}

function isInternalUrl(url) {
  const lower = String(url).toLowerCase()
  return INTERNAL_SCHEMES.some((s) => lower.startsWith(s))
}

/**
 * 归一化地址栏文本。
 * @returns {{url:string,origin:string|null,domain:string|null,scheme:string,internal:boolean}|null}
 */
function normalizeUrl(raw, options = {}) {
  const keepQuery = options.keepQuery === true
  let s = trimInput(raw)
  if (!s || !looksLikeUrl(s)) return null
  if (isInternalUrl(s)) {
    return { url: s, origin: null, domain: null, scheme: s.split(':')[0].toLowerCase(), internal: true }
  }
  // 裸域名补协议，仅为解析用；输出仍以解析结果为准（不是猜测内容）
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s) && !isInternalUrl(s)) s = 'https://' + s
  let u
  try {
    u = new URL(s)
  } catch (_) {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { url: u.href, origin: null, domain: null, scheme: u.protocol.replace(':', ''), internal: true }
  }
  const host = u.hostname.toLowerCase()
  if (!host) return null
  const origin = `${u.protocol}//${u.host}`
  let url = origin + u.pathname
  if (keepQuery && u.search) url += u.search
  if (keepQuery && u.hash) url += u.hash
  return { url, origin, domain: host, scheme: u.protocol.replace(':', ''), internal: false }
}

/** 从 URL 取域名（已归一化过的小写主机名）；取不到返回 null，不猜 */
function extractDomain(url) {
  const n = normalizeUrl(url, { keepQuery: true })
  return n ? n.domain : null
}

/** 根据进程信息判断是不是受支持的浏览器 */
function browserKeyOf(input) {
  const app = String(input && input.app ? input.app : '').toLowerCase()
  const exe = String(input && input.exePath ? input.exePath : '').toLowerCase()
  const base = exe ? exe.split(/[\\/]/).pop().replace(/\.exe$/, '') : ''
  if (base && BROWSER_MODULES[base]) return BROWSER_MODULES[base]
  if (app && APP_NAME_ALIASES[app]) return APP_NAME_ALIASES[app]
  return null
}

/** 隐私窗口判定：只看窗口标题里的公开标记，不读浏览器内部状态 */
function isPrivateWindow(windowTitle) {
  const t = String(windowTitle || '').toLowerCase()
  return PRIVATE_TITLE_MARKERS.some((m) => t.includes(m))
}

// 窗口标题里的浏览器/账号后缀（Edge 会带“个人/工作”和“和另外 N 个页面”）
const TITLE_SUFFIXES = [
  /\s*[-–—]\s*个人\s*[-–—]\s*microsoft\s*edge\s*$/i,
  /\s*[-–—]\s*工作\s*[-–—]\s*microsoft\s*edge\s*$/i,
  /\s*[-–—]\s*inprivate\s*[-–—]\s*microsoft\s*edge\s*$/i,
  /\s*[-–—]\s*microsoft\s*edge\s*$/i,
  /\s*[-–—]\s*google\s*chrome\s*$/i,
  /\s*[-–—]\s*incognito\s*$/i,
  /\s*[-–—]\s*brave\s*$/i,
  /\s*[-–—]\s*mozilla\s*firefox\s*$/i,
  /\s*[-–—]\s*隐私浏览\s*$/i,
  /\s*[-–—]\s*private browsing\s*$/i
]

const MORE_TABS = [/\s*和另外\s*\d+\s*个页面\s*$/i, /\s*and\s+\d+\s+more\s+pages?\s*$/i]

/** 从窗口标题还原页面标题：只做已知后缀剥离，剥完为空则原样返回 */
function pageTitleFromWindowTitle(windowTitle) {
  let t = trimInput(windowTitle)
  if (!t) return null
  const original = t
  for (let i = 0; i < 3; i++) {
    let changed = false
    for (const re of MORE_TABS) {
      if (re.test(t)) {
        t = t.replace(re, '')
        changed = true
      }
    }
    for (const re of TITLE_SUFFIXES) {
      if (re.test(t)) {
        t = t.replace(re, '')
        changed = true
      }
    }
    if (!changed) break
  }
  t = trimInput(t)
  if (!t || t === original) return original
  return t || original
}

module.exports = {
  BROWSER_MODULES,
  APP_NAME_ALIASES,
  INTERNAL_SCHEMES,
  looksLikeUrl,
  isInternalUrl,
  normalizeUrl,
  extractDomain,
  browserKeyOf,
  isPrivateWindow,
  pageTitleFromWindowTitle
}
