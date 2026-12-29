'use strict'

// 应用上下文识别入口（任务07-A，独立模块，暂不接入主程序）。
//
// 输入只消费已有采集结果：
//   - 窗口样本：app / title / exePath（窗口采集把 exePath 放在 meta 里）
//   - 浏览器记录：url / pageTitle / browser（url-collector 已经探测好的结果，不重复探测）
//
// 输出统一 7 字段：app、category、documentName、projectName、filePath、projectPath、confidence。
// 拿不到的字段一律 null；绝对路径只在标题里原样出现时才返回，绝不根据项目名拼路径。
//
// 后续集成方式（本轮不做）：
//   windowCollector.onSample((sample, meta) => recognizeWindow(sample, meta))
//   urlCollector.on('record', (record) => recognizeBrowserRecord(record))
//
// 设计参考（仅参考思路，未复制代码）：
//   - ActivityWatch `aw-watcher-window`（MPL-2.0）：进程名 + 窗口标题的前台模型；
//     ActivityWatch 的精确 VS Code 项目/文件来自 aw-watcher-vscode 扩展，不来自标题解析。
//   - DailyBee `packages/tracker/src/title.ts`（AGPL-3.0-only）：去应用后缀、按分隔符拆标题；
//     按 SOURCE_MAP 结论只读设计，未搬运代码。

const { browserKeyOf, pageTitleFromWindowTitle } = require('../browser/url-parse')
const { CATEGORY, ADAPTERS, matchAdapter, exeBaseOf } = require('./app-adapters')
const { strOrNull, cleanTitle, isPlaceholderTitle } = require('./title-parse')

const CONFIDENCE = Object.freeze({
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
  UNKNOWN: 'unknown'
})

const CONFIDENCE_RANK = { unknown: 0, low: 1, medium: 2, high: 3 }

/**
 * 输入归一化。兼容三种调用方式：
 *   recognizeContext({ app, exePath, windowTitle })
 *   recognizeContext({ app, title })                 // 窗口样本
 *   recognizeContext({ browser, url, title, windowTitle }) // 浏览器采集记录（title=页面标题）
 */
function normalizeInput(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const browser = strOrNull(input.browser)
  const url = strOrNull(input.url)
  const pageTitle = strOrNull(input.pageTitle)
  const domain = strOrNull(input.domain)
  const isRecord = Boolean(browser || url || pageTitle || domain || input.private === true)
  const rawTitle = strOrNull(input.title)
  let windowTitle = strOrNull(input.windowTitle)
  let page = pageTitle
  if (!isRecord) {
    windowTitle = windowTitle || rawTitle
  } else if (!page && rawTitle) {
    if (windowTitle) {
      // 记录形状：windowTitle + title(=页面标题)
      page = rawTitle
    } else {
      // 既有调用方可能把窗口标题直接放在 title 里；带浏览器后缀时按窗口标题处理
      const cleaned = cleanTitle(rawTitle)
      const stripped = pageTitleFromWindowTitle(cleaned)
      if (stripped && stripped !== cleaned) windowTitle = rawTitle
      else page = rawTitle
    }
  }
  return {
    app: strOrNull(input.app) || strOrNull(input.processName) || strOrNull(input.owner),
    exePath: strOrNull(input.exePath) || strOrNull(input.exe),
    windowTitle,
    pageTitle: page,
    url,
    browser,
    domain,
    private: input.private === true,
    isRecord
  }
}

function minConfidence(a, b) {
  return (CONFIDENCE_RANK[a] || 0) <= (CONFIDENCE_RANK[b] || 0) ? a : b
}

function makeContext(app, category, p, confidence) {
  return {
    app: app || null,
    category: category || null,
    documentName: strOrNull(p && p.documentName),
    projectName: strOrNull(p && p.projectName),
    filePath: strOrNull(p && p.filePath),
    projectPath: strOrNull(p && p.projectPath),
    confidence: confidence || CONFIDENCE.UNKNOWN
  }
}

function hasAnyContext(ctx) {
  return Boolean(ctx.documentName || ctx.projectName || ctx.filePath || ctx.projectPath)
}

function isPdfName(name) {
  return Boolean(name && /\.pdf$/i.test(name))
}

function isPdfUrl(url) {
  if (!url) return false
  try {
    return /\.pdf$/i.test(new URL(url).pathname)
  } catch (_) {
    return /\.pdf(?:$|[?#])/i.test(url)
  }
}

/** 从 URL 取最后一段文件名；只处理 http/https，其他协议不猜 */
function fileNameFromUrl(url) {
  if (!url) return null
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const parts = u.pathname.split('/').filter(Boolean)
    if (!parts.length) return null
    const last = parts[parts.length - 1]
    try {
      return decodeURIComponent(last) || null
    } catch (_) {
      return last || null
    }
  } catch (_) {
    return null
  }
}

/** 去掉隐私模式标记（InPrivate / 无痕）：它不是页面名，不能当 documentName */
function stripPrivateMarker(text) {
  const t = strOrNull(text)
  if (!t) return null
  const stripped = t
    .replace(/\s*[-–—|·]\s*(?:\[InPrivate\]|InPrivate|\[无痕模式\]|无痕模式|\[无痕\]|无痕)\s*$/i, '')
    .trim()
  return stripped || null
}

/** 浏览器：分类只到“浏览/PDF”，文件路径类字段一律 null（URL 不是本地路径） */
function buildBrowserContext(input, browserKey) {
  // 先去掉零宽字符：Edge 标题里的 “Microsoft​ Edge” 带 U+200B，不去掉会匹配不到后缀。
  // 历史记录里的 page_title 可能仍是整条窗口标题，这里统一再剥一次标签页数/浏览器后缀。
  const rawPage = cleanTitle(input.pageTitle)
  const windowTitle = cleanTitle(input.windowTitle)
  const source = rawPage || windowTitle
  const page = stripPrivateMarker(source ? pageTitleFromWindowTitle(source) : null)
  const pageName = isPlaceholderTitle(page) ? null : page
  const documentName = pageName || fileNameFromUrl(input.url)
  const pdf = isPdfUrl(input.url) || isPdfName(documentName)
  let confidence = CONFIDENCE.LOW
  if (input.url) confidence = CONFIDENCE.HIGH
  else if (documentName) confidence = CONFIDENCE.MEDIUM
  return makeContext(
    browserKey,
    pdf ? CATEGORY.PDF : CATEGORY.BROWSING,
    { documentName },
    confidence
  )
}

/** 适配器命中后的统一收口：置信度不能超过匹配方式的强度，没上下文的再降一档 */
function finalize(match, parsed) {
  const p = parsed || {}
  const cap = match.strength === 'exe' ? CONFIDENCE.HIGH : match.strength === 'app' ? CONFIDENCE.MEDIUM : CONFIDENCE.LOW
  const confidence = minConfidence(p.confidence || cap, cap)
  const ctx = makeContext(match.adapter.id, match.adapter.category, p, confidence)
  if (!hasAnyContext(ctx)) ctx.confidence = minConfidence(ctx.confidence, CONFIDENCE.MEDIUM)
  return ctx
}

/** 未命中任何适配器：保留真实的应用名，分类留空，明确标记 unknown */
function buildUnknownContext(input) {
  const rawApp = input.app || (input.exePath ? exeBaseOf(input.exePath) : null)
  return makeContext(rawApp, null, {}, CONFIDENCE.UNKNOWN)
}

/**
 * 识别一个应用上下文。永不抛出。
 * @param {object} raw 见 normalizeInput
 * @returns {{app:string|null,category:string|null,documentName:string|null,projectName:string|null,filePath:string|null,projectPath:string|null,confidence:string}}
 */
function recognizeContext(raw) {
  const input = normalizeInput(raw)
  const browserKey = input.browser || browserKeyOf({ app: input.app, exePath: input.exePath })
  if (browserKey) return buildBrowserContext(input, browserKey)
  // 适配器只关心窗口形状：app / exePath / title
  const windowInput = { app: input.app, exePath: input.exePath, title: input.windowTitle }
  const match = matchAdapter(windowInput)
  if (!match) return buildUnknownContext(input)
  return finalize(match, match.adapter.parse(windowInput, match.adapter))
}

/**
 * 消费窗口采集模块的样本（ActivitySample + meta.exePath）。
 * 浏览器 URL 不走这里，使用 recognizeBrowserRecord 消费已有的 url-collector 记录。
 */
function recognizeWindow(sample, meta = {}) {
  const s = sample && typeof sample === 'object' ? sample : {}
  return recognizeContext({
    app: s.app,
    exePath: (meta && meta.exePath) || s.exePath || null,
    windowTitle: s.title
  })
}

/** 消费 url-collector 的 record：title 是页面标题，windowTitle 是原始窗口标题 */
function recognizeBrowserRecord(record) {
  const r = record && typeof record === 'object' ? record : {}
  return recognizeContext({
    app: r.app,
    exePath: r.exePath || null,
    browser: r.browser,
    url: r.url,
    pageTitle: r.title,
    windowTitle: r.windowTitle,
    domain: r.domain,
    private: r.private
  })
}

/**
 * 带证据的识别结果，供测试程序/审查日志使用；业务侧只用 recognizeContext。
 * @returns {{context:object,evidence:object}}
 */
function explainContext(raw) {
  const input = normalizeInput(raw)
  const browserKey = input.browser || browserKeyOf({ app: input.app, exePath: input.exePath })
  const match = browserKey
    ? null
    : matchAdapter({ app: input.app, exePath: input.exePath, title: input.windowTitle })
  return {
    context: recognizeContext(raw),
    evidence: {
      app: input.app,
      exePath: input.exePath,
      windowTitle: input.windowTitle,
      pageTitle: input.pageTitle,
      url: input.url,
      browser: browserKey || null,
      matchedBy: browserKey ? 'browser' : match ? match.strength : null,
      adapter: browserKey ? `browser:${browserKey}` : match ? match.adapter.id : null
    }
  }
}

module.exports = {
  CATEGORY,
  CONFIDENCE,
  ADAPTERS,
  recognizeContext,
  recognizeWindow,
  recognizeBrowserRecord,
  explainContext
}
