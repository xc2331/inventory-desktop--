'use strict'

// 应用适配器表：把「进程名 / EXE 路径 / 窗口标题」映射成统一的应用上下文。
//
// 设计参考（仅参考思路，未复制代码）：
//  - ActivityWatch `aw-watcher-window`（MPL-2.0）：Windows 下用进程名 + 窗口标题描述前台应用；
//    UWP 窗口由 ApplicationFrameHost.exe 托管，需要看子窗口（本模块只消费已有采集结果，不重复采集）。
//  - ActivityWatch `aw-core classify`（MPL-2.0）：分类与规则分离；本模块用适配器而非规则引擎。
//  - DailyBee `packages/tracker/src/title.ts`（AGPL-3.0-only）：应用名别名表、去后缀、按分隔符拆标题；
//    该仓库为 AGPL，按 SOURCE_MAP 结论只参考设计，代码独立重写。
//
// 约定：
//  - exeNames 是 EXE 文件名去 .exe、转小写后的值（强证据）；
//  - appNames 是窗口所有者描述名（中强度证据）；
//  - titleSuffixes 只在拿不到进程名/EXE 路径时兜底（弱证据）；
//  - parse() 只返回能从标题确认的字段，取不到就不写（上层统一填 null）。

const path = require('path')
const {
  strOrNull,
  stripSuffix,
  endsWithSuffix,
  splitSegments,
  looksLikeFileName,
  stripDirtyMarker,
  extractAbsolutePath,
  basenameOf,
  isPlaceholderTitle,
  isExplorerVirtual,
  stripAdminPrefix,
  stripOfficeMarkers
} = require('./title-parse')

const CATEGORY = Object.freeze({
  CODING: 'coding',
  OFFICE: 'office',
  FILE_MANAGER: 'file-manager',
  PDF: 'pdf',
  TERMINAL: 'terminal',
  BROWSING: 'browsing'
})

// ---------- 编辑器 / IDE ----------

/** VS Code、Cursor、TRAE 共用：`文件 - 项目 - 应用名` */
function parseIdeTitle(input, adapter) {
  let text = stripSuffix(input.title, adapter.titleSuffixes)
  if (!text) return { confidence: 'medium' }
  text = stripDirtyMarker(text)
  if (!text || isPlaceholderTitle(text)) return { confidence: 'medium' }

  const abs = extractAbsolutePath(text)
  if (abs) {
    const base = basenameOf(abs)
    if (base && looksLikeFileName(base)) return { documentName: base, filePath: abs, confidence: 'high' }
    return { projectName: base, projectPath: abs, confidence: 'high' }
  }

  const segments = splitSegments(text)
  if (!segments.length) return { confidence: 'medium' }
  if (segments.length === 1) {
    const only = segments[0]
    // 单段标题：像文件名就当文档，否则当项目名（TRAE SOLO 常见“只有工作区名”的标题）
    if (looksLikeFileName(only)) return { documentName: only, confidence: 'medium' }
    return { projectName: only, confidence: 'medium' }
  }
  // `文件 - 项目`；项目名里本身带 “ - ” 时只保留最后一段，并降为 medium
  return {
    documentName: segments[0],
    projectName: segments[segments.length - 1],
    confidence: segments.length === 2 ? 'high' : 'medium'
  }
}

// ---------- Office ----------

const OFFICE_NAMES = new Set()

function isUntitledOfficeDoc(text) {
  return /^(文档|工作簿|演示文稿|document|book|presentation)\s*\d+$/i.test(text)
}

/** Word / Excel / PowerPoint 等：标题通常是 `文档名 - 应用名`，一般不含完整路径 */
function parseOfficeTitle(input, adapter) {
  let text = stripSuffix(input.title, adapter.titleSuffixes)
  if (!text) return { confidence: 'medium' }
  text = stripOfficeMarkers(text)
  if (!text || isPlaceholderTitle(text)) return { confidence: 'medium' }

  const abs = extractAbsolutePath(text)
  if (abs) return { documentName: basenameOf(abs), filePath: abs, confidence: 'high' }

  // 只剩另一个 Office 应用名（例如标题是 “Word - Excel”），视为空白启动页
  if (OFFICE_NAMES.has(text.toLowerCase())) return { confidence: 'medium' }

  return {
    documentName: text,
    confidence: isUntitledOfficeDoc(text) ? 'medium' : 'high'
  }
}

function officeAdapter(id, exeNames, appNames, suffixes) {
  for (const name of [...appNames, ...suffixes]) OFFICE_NAMES.add(name.toLowerCase())
  return {
    id,
    category: CATEGORY.OFFICE,
    exeNames,
    appNames,
    titleSuffixes: suffixes,
    parse: parseOfficeTitle
  }
}

// ---------- 资源管理器 ----------

function parseExplorerTitle(input, adapter) {
  const text = stripSuffix(input.title, adapter.titleSuffixes)
  if (!text || isPlaceholderTitle(text)) return { confidence: 'medium' }

  const abs = extractAbsolutePath(text)
  if (abs) {
    const name = basenameOf(abs)
    return { documentName: name, projectName: name, projectPath: abs, confidence: 'high' }
  }
  // 此电脑 / 网络 / 回收站：是虚拟位置，不当成文档或目录
  if (isExplorerVirtual(text)) return { confidence: 'medium' }
  return { documentName: text, confidence: 'high' }
}

// ---------- PDF 阅读器 ----------

const PDF_READER_NAMES = new Set()
const PDF_NAME_RE = /\.pdf$/i

function parsePdfTitle(input, adapter) {
  const text = stripSuffix(input.title, adapter.titleSuffixes)
  if (!text || isPlaceholderTitle(text)) return { confidence: 'medium' }

  const abs = extractAbsolutePath(text)
  if (abs) return { documentName: basenameOf(abs), filePath: abs, confidence: 'high' }
  if (PDF_READER_NAMES.has(text.toLowerCase())) return { confidence: 'medium' }

  return {
    documentName: text,
    confidence: PDF_NAME_RE.test(text) ? 'high' : 'medium'
  }
}

function pdfAdapter(id, exeNames, appNames, suffixes) {
  for (const name of [...appNames, ...suffixes]) PDF_READER_NAMES.add(name.toLowerCase())
  return {
    id,
    category: CATEGORY.PDF,
    exeNames,
    appNames,
    titleSuffixes: suffixes,
    parse: parsePdfTitle
  }
}

// ---------- 终端 ----------

const SHELL_NAMES = new Set([
  'windows powershell',
  'powershell',
  '命令提示符',
  'command prompt',
  'cmd',
  'cmd.exe',
  'bash',
  'wsl',
  'git bash',
  'zsh',
  'fish',
  '终端',
  'terminal'
])

function isShellName(text) {
  const t = strOrNull(text)
  if (!t) return false
  const lower = t.toLowerCase()
  if (SHELL_NAMES.has(lower)) return true
  if (/^powershell(\s+\d+(?:\.\d+)*)?$/i.test(t)) return true
  if (/^ubuntu(?:[- ]\d+(?:\.\d+)*)?$/i.test(t)) return true
  return false
}

/** 终端：只有标题里出现 Windows 绝对路径时才给 projectPath，WSL 的 ~/xxx 不猜 */
function parseTerminalTitle(input, adapter) {
  let text = stripAdminPrefix(input.title)
  text = stripSuffix(text, adapter.titleSuffixes)
  if (!text || isPlaceholderTitle(text)) return { confidence: 'low' }

  const abs = extractAbsolutePath(text)
  if (abs) {
    const name = basenameOf(abs)
    return { projectName: name, projectPath: abs, confidence: 'high' }
  }
  if (isShellName(text)) return { confidence: 'low' }
  // 自定义标题（可能是项目名）但没有路径证据：不猜
  return { confidence: 'low' }
}

// ---------- 适配器注册表 ----------

const ADAPTERS = [
  {
    id: 'vscode',
    category: CATEGORY.CODING,
    exeNames: ['code', 'code - insiders', 'code-insiders'],
    appNames: ['visual studio code', 'visual studio code - insiders', 'vs code'],
    titleSuffixes: ['Visual Studio Code - Insiders', 'Visual Studio Code'],
    parse: parseIdeTitle
  },
  {
    id: 'cursor',
    category: CATEGORY.CODING,
    exeNames: ['cursor'],
    appNames: ['cursor'],
    titleSuffixes: ['Cursor'],
    parse: parseIdeTitle
  },
  {
    id: 'trae',
    category: CATEGORY.CODING,
    exeNames: ['trae', 'trae cn', 'trae solo', 'trae solo cn'],
    appNames: ['trae', 'trae cn', 'trae solo', 'trae solo cn'],
    titleSuffixes: ['TRAE SOLO CN', 'TRAE SOLO', 'TRAE CN', 'Trae CN', 'TRAE', 'Trae'],
    parse: parseIdeTitle
  },
  officeAdapter('word', ['winword'], ['microsoft word', 'word'], ['Microsoft Word', 'Word']),
  officeAdapter('excel', ['excel'], ['microsoft excel', 'excel'], ['Microsoft Excel', 'Excel']),
  officeAdapter(
    'powerpoint',
    ['powerpnt'],
    ['microsoft powerpoint', 'powerpoint'],
    ['Microsoft PowerPoint', 'PowerPoint']
  ),
  officeAdapter('outlook', ['outlook'], ['microsoft outlook', 'outlook'], ['Microsoft Outlook', 'Outlook']),
  officeAdapter('onenote', ['onenote'], ['microsoft onenote', 'onenote'], ['Microsoft OneNote', 'OneNote']),
  officeAdapter('access', ['msaccess'], ['microsoft access', 'access'], ['Microsoft Access', 'Access']),
  officeAdapter('visio', ['visio'], ['microsoft visio', 'visio'], ['Microsoft Visio', 'Visio']),
  officeAdapter('publisher', ['mspub'], ['microsoft publisher', 'publisher'], ['Microsoft Publisher', 'Publisher']),
  {
    id: 'explorer',
    category: CATEGORY.FILE_MANAGER,
    exeNames: ['explorer'],
    appNames: ['windows 资源管理器', 'windows explorer', 'file explorer', '文件资源管理器'],
    titleSuffixes: ['文件资源管理器', 'File Explorer', 'Windows Explorer', 'Windows 资源管理器'],
    parse: parseExplorerTitle
  },
  pdfAdapter(
    'acrobat',
    ['acrobat', 'acrord32', 'acrobat reader'],
    ['adobe acrobat', 'adobe acrobat reader dc', 'adobe acrobat reader'],
    ['Adobe Acrobat Reader DC', 'Adobe Acrobat Reader', 'Adobe Acrobat DC', 'Adobe Acrobat']
  ),
  pdfAdapter('sumatrapdf', ['sumatrapdf'], ['sumatrapdf'], ['SumatraPDF']),
  pdfAdapter(
    'foxit',
    ['foxitreader', 'foxitpdfreader', 'foxitphantompdf'],
    ['foxit pdf reader', 'foxit reader', 'foxit phantompdf'],
    ['Foxit PDF Reader', 'Foxit Reader', 'Foxit PhantomPDF']
  ),
  pdfAdapter('pdf-xchange', ['pdfxedit'], ['pdf-xchange editor'], ['PDF-XChange Editor']),
  pdfAdapter('nitro', ['nitropro', 'nitropdfreader'], ['nitro pdf pro', 'nitro reader'], ['Nitro PDF Pro', 'Nitro Reader']),
  {
    id: 'terminal',
    category: CATEGORY.TERMINAL,
    exeNames: [
      'windowsterminal',
      'wt',
      'cmd',
      'powershell',
      'pwsh',
      'conhost',
      'openconsole',
      'alacritty',
      'wezterm-gui',
      'wezterm',
      'mintty',
      'tabby',
      'hyper',
      'terminus'
    ],
    appNames: ['windows terminal', 'windows 终端', 'terminal', 'windows powershell', 'powershell', '命令提示符', 'command prompt'],
    titleSuffixes: ['Windows Terminal', 'Windows 终端', '命令提示符', 'Command Prompt', 'Windows PowerShell', 'PowerShell', 'Terminal'],
    parse: parseTerminalTitle
  }
]

/** EXE 文件名（去 .exe、小写）；取不到返回 null */
function exeBaseOf(exePath) {
  const t = strOrNull(exePath)
  if (!t) return null
  const base = path.win32.basename(t).replace(/\.exe$/i, '').trim().toLowerCase()
  return base || null
}

/**
 * 选适配器。优先级：EXE 文件名 > 应用名 > 标题后缀（仅当没有进程信息）。
 * @returns {{adapter:object,strength:'exe'|'app'|'title'}|null}
 */
function matchAdapter(input = {}) {
  const exeBase = exeBaseOf(input.exePath)
  const appName = (strOrNull(input.app) || '').toLowerCase()

  if (exeBase) {
    for (const adapter of ADAPTERS) {
      if (adapter.exeNames.includes(exeBase)) return { adapter, strength: 'exe' }
    }
  }
  if (appName) {
    for (const adapter of ADAPTERS) {
      if (adapter.appNames.includes(appName)) return { adapter, strength: 'app' }
    }
  }
  // 只有标题时才兜底；已知但未覆盖的应用（有 app/exe 但没命中）不靠标题硬猜
  if (!exeBase && !appName && strOrNull(input.title)) {
    for (const adapter of ADAPTERS) {
      if (endsWithSuffix(input.title, adapter.titleSuffixes)) return { adapter, strength: 'title' }
    }
  }
  return null
}

module.exports = { CATEGORY, ADAPTERS, matchAdapter, exeBaseOf }
