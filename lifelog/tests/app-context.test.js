'use strict'

// 07-A 应用上下文识别：纯函数单元测试。
// 运行：node lifelog/tests/app-context.test.js
// 不启动 Electron、不读写数据库、不探测浏览器、不修改 UI。

const assert = require('assert')
const {
  recognizeContext,
  recognizeWindow,
  recognizeBrowserRecord,
  explainContext
} = require('../context')
const fixture = require('./fixtures/app-context-windows.json')

const OUTPUT_KEYS = ['app', 'category', 'documentName', 'projectName', 'filePath', 'projectPath', 'confidence']
const NULL_CONTEXT = {
  documentName: null,
  projectName: null,
  filePath: null,
  projectPath: null
}

let passed = 0
let failed = 0

function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (e) {
    failed += 1
    console.error(`FAIL ${name}`)
    console.error(`     ${e && e.message ? e.message : e}`)
  }
}

/** 统一输出的 7 个字段、顺序、类型必须稳定 */
function checkShape(ctx) {
  assert.deepStrictEqual(Object.keys(ctx), OUTPUT_KEYS, '输出字段/顺序不稳定')
  for (const k of OUTPUT_KEYS) {
    assert.ok(ctx[k] === null || typeof ctx[k] === 'string', `${k} 必须是 string 或 null`)
  }
}

/** 断言指定字段，并始终检查输出形状 */
function expect(input, expected) {
  const ctx = recognizeContext(input)
  checkShape(ctx)
  for (const [k, v] of Object.entries(expected)) {
    assert.strictEqual(ctx[k], v, `${k}: 期望 ${JSON.stringify(v)}，实际 ${JSON.stringify(ctx[k])}`)
  }
  return ctx
}

// ---------- IDE ----------

test('VS Code：文件 + 项目', () => {
  const ctx = expect(
    {
      app: 'Visual Studio Code',
      exePath: 'C:\\Users\\4070\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
      title: 'app-context.js - inventory-desktop - Visual Studio Code'
    },
    {
      app: 'vscode',
      category: 'coding',
      documentName: 'app-context.js',
      projectName: 'inventory-desktop',
      filePath: null,
      projectPath: null,
      confidence: 'high'
    }
  )
  // 不猜测路径：项目名不能拼成绝对路径
  assert.strictEqual(ctx.projectPath, null)
})

test('VS Code：未保存圆点会被去掉', () => {
  expect(
    { app: 'Visual Studio Code', exePath: 'Code.exe', title: '● index.js - my-app - Visual Studio Code' },
    { app: 'vscode', documentName: 'index.js', projectName: 'my-app', confidence: 'high' }
  )
})

test('VS Code 真实样本：只有文件、没有工作区', () => {
  expect(
    { app: 'Visual Studio Code', exePath: 'Code.exe', title: 'package.json - Visual Studio Code' },
    { app: 'vscode', category: 'coding', documentName: 'package.json', projectName: null, confidence: 'medium' }
  )
})

test('VS Code Insiders：长后缀优先匹配', () => {
  expect(
    {
      app: 'Visual Studio Code - Insiders',
      exePath: 'Code - Insiders.exe',
      title: 'a.ts - proj - Visual Studio Code - Insiders'
    },
    { app: 'vscode', documentName: 'a.ts', projectName: 'proj', confidence: 'high' }
  )
})

test('Cursor：文件 + 项目', () => {
  expect(
    { app: 'Cursor', exePath: 'C:\\Users\\4070\\AppData\\Local\\Programs\\cursor\\Cursor.exe', title: 'main.py - backend - Cursor' },
    { app: 'cursor', category: 'coding', documentName: 'main.py', projectName: 'backend', confidence: 'high' }
  )
})

test('TRAE 真实样本：只有工作区名，没有文件', () => {
  expect(
    {
      app: 'TRAE SOLO CN',
      exePath: 'C:\\Users\\4070\\AppData\\Local\\Programs\\TRAE SOLO CN\\TRAE SOLO CN.exe',
      title: 'TraeWork CN'
    },
    {
      app: 'trae',
      category: 'coding',
      documentName: null,
      projectName: 'TraeWork CN',
      filePath: null,
      projectPath: null,
      confidence: 'medium'
    }
  )
})

test('TRAE：文件 + 项目', () => {
  expect(
    { app: 'TRAE', exePath: 'C:\\...\\Trae.exe', title: 'index.ts - demo - Trae' },
    { app: 'trae', documentName: 'index.ts', projectName: 'demo', confidence: 'high' }
  )
})

// ---------- Office ----------

test('Word：文档名', () => {
  expect(
    { app: 'Microsoft Word', exePath: 'WINWORD.EXE', title: '季度报告.docx - Word' },
    { app: 'word', category: 'office', documentName: '季度报告.docx', filePath: null, confidence: 'high' }
  )
})

test('Word 真实样本：空白启动页没有文档名', () => {
  expect(
    { app: 'Microsoft Word', exePath: 'WINWORD.EXE', title: 'Word' },
    { app: 'word', category: 'office', documentName: null, projectName: null, confidence: 'medium' }
  )
})

test('Word：只读 + 兼容模式标记会被去掉', () => {
  expect(
    { app: 'Microsoft Word', exePath: 'WINWORD.EXE', title: '合同.docx [只读] [兼容模式] - Word' },
    { app: 'word', documentName: '合同.docx', confidence: 'high' }
  )
})

test('Word：标题里出现完整路径时保留 filePath', () => {
  expect(
    {
      app: 'Microsoft Word',
      exePath: 'WINWORD.EXE',
      title: 'C:\\Users\\4070\\Documents\\报告.docx - Word'
    },
    {
      app: 'word',
      documentName: '报告.docx',
      filePath: 'C:\\Users\\4070\\Documents\\报告.docx',
      projectName: null,
      projectPath: null,
      confidence: 'high'
    }
  )
})

test('Excel 真实样本：空白启动页', () => {
  expect(
    { app: 'Microsoft Excel', exePath: 'EXCEL.EXE', title: 'Excel' },
    { app: 'excel', category: 'office', documentName: null, confidence: 'medium' }
  )
})

test('Excel：未保存工作簿', () => {
  expect(
    { app: 'Microsoft Excel', exePath: 'EXCEL.EXE', title: '工作簿1 - Excel' },
    { app: 'excel', documentName: '工作簿1', confidence: 'medium' }
  )
})

test('PowerPoint：文档名', () => {
  expect(
    { app: 'Microsoft PowerPoint', exePath: 'POWERPNT.EXE', title: 'Q4 汇报.pptx - PowerPoint' },
    { app: 'powerpoint', category: 'office', documentName: 'Q4 汇报.pptx', confidence: 'high' }
  )
})

// ---------- 资源管理器 ----------

test('资源管理器真实样本：下载文件夹', () => {
  expect(
    { app: 'Windows 资源管理器', exePath: 'C:\\Windows\\explorer.exe', title: '下载 - 文件资源管理器' },
    {
      app: 'explorer',
      category: 'file-manager',
      documentName: '下载',
      projectName: null,
      filePath: null,
      projectPath: null,
      confidence: 'high'
    }
  )
})

test('资源管理器：标题带完整路径', () => {
  expect(
    {
      app: 'Windows 资源管理器',
      exePath: 'explorer.exe',
      title: 'C:\\Users\\4070\\Documents\\trae_projects - 文件资源管理器'
    },
    {
      app: 'explorer',
      documentName: 'trae_projects',
      projectName: 'trae_projects',
      filePath: null,
      projectPath: 'C:\\Users\\4070\\Documents\\trae_projects',
      confidence: 'high'
    }
  )
})

test('资源管理器：此电脑是虚拟位置，不当成目录', () => {
  expect(
    { app: 'Windows 资源管理器', exePath: 'explorer.exe', title: '此电脑 - 文件资源管理器' },
    { app: 'explorer', category: 'file-manager', ...NULL_CONTEXT, confidence: 'medium' }
  )
})

test('资源管理器：磁盘卷标不构造成路径', () => {
  expect(
    { app: 'Windows 资源管理器', exePath: 'explorer.exe', title: '本地磁盘 (C:) - 文件资源管理器' },
    {
      app: 'explorer',
      documentName: '本地磁盘 (C:)',
      projectPath: null,
      confidence: 'high'
    }
  )
})

// ---------- PDF ----------

test('SumatraPDF：标题带完整路径', () => {
  expect(
    {
      app: 'SumatraPDF',
      exePath: 'C:\\Program Files\\SumatraPDF\\SumatraPDF.exe',
      title: 'C:\\Users\\4070\\Documents\\report.pdf - SumatraPDF'
    },
    {
      app: 'sumatrapdf',
      category: 'pdf',
      documentName: 'report.pdf',
      filePath: 'C:\\Users\\4070\\Documents\\report.pdf',
      projectName: null,
      projectPath: null,
      confidence: 'high'
    }
  )
})

test('Acrobat：只有文件名', () => {
  expect(
    { app: 'Adobe Acrobat Reader DC', exePath: 'AcroRd32.exe', title: '合同.pdf - Adobe Acrobat Reader DC' },
    { app: 'acrobat', category: 'pdf', documentName: '合同.pdf', filePath: null, confidence: 'high' }
  )
})

test('Acrobat：64 位后缀不影响识别', () => {
  expect(
    {
      app: 'Adobe Acrobat Reader DC',
      exePath: 'AcroRd32.exe',
      title: '合同.pdf - Adobe Acrobat Reader DC (64-bit)'
    },
    { app: 'acrobat', category: 'pdf', documentName: '合同.pdf', confidence: 'high' }
  )
})

test('Acrobat：首页没有打开文档', () => {
  expect(
    { app: 'Adobe Acrobat Reader DC', exePath: 'AcroRd32.exe', title: 'Adobe Acrobat Reader DC' },
    { app: 'acrobat', category: 'pdf', ...NULL_CONTEXT, confidence: 'medium' }
  )
})

// ---------- 终端 ----------

test('Windows Terminal：标题带工作目录', () => {
  expect(
    {
      app: 'Windows Terminal',
      exePath: 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal\\WindowsTerminal.exe',
      title: 'C:\\Users\\4070\\Documents\\trae_projects\\inventory-desktop - Windows Terminal'
    },
    {
      app: 'terminal',
      category: 'terminal',
      documentName: null,
      projectName: 'inventory-desktop',
      filePath: null,
      projectPath: 'C:\\Users\\4070\\Documents\\trae_projects\\inventory-desktop',
      confidence: 'high'
    }
  )
})

test('终端：em dash 分隔符', () => {
  expect(
    { app: 'Windows Terminal', exePath: 'WindowsTerminal.exe', title: 'C:\\work\\proj — PowerShell' },
    { app: 'terminal', projectName: 'proj', projectPath: 'C:\\work\\proj', confidence: 'high' }
  )
})

test('PowerShell：只有 shell 名，没有目录', () => {
  expect(
    { app: 'Windows PowerShell', exePath: 'powershell.exe', title: 'Windows PowerShell' },
    { app: 'terminal', category: 'terminal', ...NULL_CONTEXT, confidence: 'low' }
  )
})

test('PowerShell：管理员前缀会被去掉', () => {
  expect(
    { app: 'Windows PowerShell', exePath: 'powershell.exe', title: '管理员: Windows PowerShell' },
    { app: 'terminal', category: 'terminal', ...NULL_CONTEXT, confidence: 'low' }
  )
})

test('终端：WSL 的 ~/project 不当成 Windows 路径', () => {
  expect(
    { app: 'Windows Terminal', exePath: 'WindowsTerminal.exe', title: 'user@host: ~/project' },
    { app: 'terminal', category: 'terminal', ...NULL_CONTEXT, confidence: 'low' }
  )
})

// ---------- 浏览器采集结果 ----------

test('浏览器记录：URL + 页面标题', () => {
  expect(
    {
      browser: 'edge',
      title: 'Example Domain',
      url: 'https://example.com/x',
      windowTitle: 'Example Domain - 个人 - Microsoft Edge'
    },
    { app: 'edge', category: 'browsing', ...NULL_CONTEXT, documentName: 'Example Domain', confidence: 'high' }
  )
})

test('浏览器记录：隐私窗口没有 URL', () => {
  expect(
    {
      browser: 'edge',
      title: '无标题',
      url: null,
      windowTitle: '无标题 - [InPrivate] - Microsoft Edge',
      private: true
    },
    { app: 'edge', category: 'browsing', ...NULL_CONTEXT, confidence: 'low' }
  )
})

test('浏览器记录：PDF 归到 pdf 分类', () => {
  expect(
    { browser: 'edge', title: 'report.pdf', url: 'https://example.com/files/report.pdf' },
    { app: 'edge', category: 'pdf', documentName: 'report.pdf', confidence: 'high' }
  )
})

test('浏览器记录：只有 URL 时用文件名', () => {
  expect(
    { browser: 'edge', url: 'https://example.com/files/notes.txt' },
    { app: 'edge', category: 'browsing', documentName: 'notes.txt', confidence: 'high' }
  )
})

test('真实浏览器记录：page_title 仍带标签页数和零宽后缀时会被清洗', () => {
  const ctx = recognizeBrowserRecord({
    app: 'Microsoft Edge',
    browser: 'edge',
    windowTitle: 'Example Domain 和另外 3 个页面 - 个人 - Microsoft\u200b Edge',
    title: 'Example Domain 和另外 3 个页面 - 个人 - Microsoft\u200b Edge',
    url: 'https://example.com/recover-20261215-235250',
    domain: 'example.com',
    private: false,
    source: 'uia'
  })
  checkShape(ctx)
  assert.strictEqual(ctx.app, 'edge')
  assert.strictEqual(ctx.category, 'browsing')
  assert.strictEqual(ctx.documentName, 'Example Domain')
  assert.strictEqual(ctx.confidence, 'high')
})

test('浏览器：窗口标题和 URL 混在一起传入时不把后缀当页面标题', () => {
  expect(
    { app: 'Microsoft Edge', title: 'Example Domain - Microsoft Edge', url: 'https://example.com/x' },
    { app: 'edge', category: 'browsing', documentName: 'Example Domain', confidence: 'high' }
  )
})

test('浏览器窗口样本真实数据：从窗口标题还原页面标题', () => {
  expect(
    {
      app: 'Microsoft Edge',
      exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      title: '*anima-@ICHIZEN RYUU2-pref2p - ComfyUI 和另外 4 个页面 - 个人 - Microsoft​ Edge'
    },
    {
      app: 'edge',
      category: 'browsing',
      documentName: '*anima-@ICHIZEN RYUU2-pref2p - ComfyUI',
      projectName: null,
      filePath: null,
      projectPath: null,
      confidence: 'medium'
    }
  )
})

// ---------- 未识别 / 兜底 ----------

test('未识别应用：WorkBuddy 保留原名，分类留空', () => {
  expect(
    { app: 'WorkBuddy', exePath: 'C:\\Program Files\\WorkBuddy\\versions\\5.13.1\\WorkBuddy-app.exe', title: 'WorkBuddy' },
    { app: 'WorkBuddy', category: null, ...NULL_CONTEXT, confidence: 'unknown' }
  )
})

test('未识别应用：Cherry Studio 保留原名，分类留空', () => {
  expect(
    { app: 'Cherry Studio', exePath: 'C:\\Program Files\\Cherry Studio\\Cherry Studio.exe', title: 'Cherry Studio' },
    { app: 'Cherry Studio', category: null, ...NULL_CONTEXT, confidence: 'unknown' }
  )
})

test('已有进程信息但未覆盖的应用：不被标题后缀误判', () => {
  expect(
    { app: 'Notepad', exePath: 'notepad.exe', title: 'notes - Visual Studio Code' },
    { app: 'Notepad', category: null, ...NULL_CONTEXT, confidence: 'unknown' }
  )
})

test('只有标题、没有进程信息：弱证据兜底，置信度 low', () => {
  expect(
    { title: 'notes.txt - Visual Studio Code' },
    { app: 'vscode', category: 'coding', documentName: 'notes.txt', projectName: null, confidence: 'low' }
  )
})

test('空输入：全部 null，不抛异常', () => {
  expect({}, { app: null, category: null, ...NULL_CONTEXT, confidence: 'unknown' })
})

test('只有应用名（无 EXE）：置信度不超过 medium', () => {
  expect(
    { app: 'Microsoft Word', title: '报告.docx - Word' },
    { app: 'word', category: 'office', documentName: '报告.docx', confidence: 'medium' }
  )
})

test('只有应用名：资源管理器', () => {
  expect(
    { app: 'Windows 资源管理器', title: '下载 - 文件资源管理器' },
    { app: 'explorer', category: 'file-manager', documentName: '下载', confidence: 'medium' }
  )
})

// ---------- 与已有采集底座的桥接 ----------

test('recognizeWindow：消费窗口样本 + meta.exePath', () => {
  const ctx = recognizeWindow(
    { app: 'Visual Studio Code', title: 'package.json - Visual Studio Code' },
    { exePath: 'C:\\Users\\4070\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe' }
  )
  checkShape(ctx)
  assert.strictEqual(ctx.app, 'vscode')
  assert.strictEqual(ctx.documentName, 'package.json')
})

test('recognizeBrowserRecord：消费 url-collector 记录', () => {
  const ctx = recognizeBrowserRecord({
    browser: 'edge',
    title: 'Example Domain',
    url: 'https://example.com/',
    windowTitle: 'Example Domain - Microsoft Edge',
    domain: 'example.com'
  })
  checkShape(ctx)
  assert.strictEqual(ctx.app, 'edge')
  assert.strictEqual(ctx.category, 'browsing')
  assert.strictEqual(ctx.documentName, 'Example Domain')
  assert.strictEqual(ctx.confidence, 'high')
})

// ---------- 真实窗口样本回归 ----------

const REAL_EXPECT = {
  'TRAE SOLO CN': { app: 'trae', category: 'coding', documentName: null, projectName: 'TraeWork CN', confidence: 'medium' },
  'Visual Studio Code': {
    app: 'vscode',
    category: 'coding',
    documentName: 'package.json',
    projectName: null,
    confidence: 'medium'
  },
  'Microsoft Word': { app: 'word', category: 'office', documentName: null, confidence: 'medium' },
  'Microsoft Excel': { app: 'excel', category: 'office', documentName: null, confidence: 'medium' },
  'Microsoft PowerPoint': { app: 'powerpoint', category: 'office', documentName: null, confidence: 'medium' },
  'Windows 资源管理器': {
    app: 'explorer',
    category: 'file-manager',
    documentName: '下载',
    projectName: null,
    confidence: 'high'
  },
  'Microsoft Edge': {
    app: 'edge',
    category: 'browsing',
    documentName: '*anima-@ICHIZEN RYUU2-pref2p - ComfyUI',
    projectName: null,
    confidence: 'medium'
  },
  WorkBuddy: { app: 'WorkBuddy', category: null, ...NULL_CONTEXT, confidence: 'unknown' },
  'Cherry Studio': { app: 'Cherry Studio', category: null, ...NULL_CONTEXT, confidence: 'unknown' }
}

test('真实窗口样本：9 个窗口逐一回归', () => {
  assert.ok(Array.isArray(fixture.windows) && fixture.windows.length === 9, '真实样本数量应为 9')
  for (const w of fixture.windows) {
    const expected = REAL_EXPECT[w.owner]
    assert.ok(expected, `缺少 ${w.owner} 的期望值`)
    expect({ app: w.owner, exePath: w.exe, title: w.title }, expected)
  }
})

test('explainContext：证据字段可用于审查', () => {
  const trae = explainContext({
    app: 'TRAE SOLO CN',
    exePath: 'C:\\Users\\4070\\AppData\\Local\\Programs\\TRAE SOLO CN\\TRAE SOLO CN.exe',
    title: 'TraeWork CN'
  })
  assert.strictEqual(trae.evidence.matchedBy, 'exe')
  assert.strictEqual(trae.evidence.adapter, 'trae')

  const unknown = explainContext({ app: 'WorkBuddy', exePath: 'WorkBuddy-app.exe', title: 'WorkBuddy' })
  assert.strictEqual(unknown.evidence.matchedBy, null)
  assert.strictEqual(unknown.evidence.adapter, null)

  const edge = explainContext({
    app: 'Microsoft Edge',
    exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    title: 'Example - Microsoft Edge'
  })
  assert.strictEqual(edge.evidence.matchedBy, 'browser')
  assert.strictEqual(edge.evidence.adapter, 'browser:edge')
})

// ---------- 汇总 ----------

console.log('')
console.log(`结果：通过 ${passed}，失败 ${failed}`)
if (failed > 0) process.exitCode = 1
