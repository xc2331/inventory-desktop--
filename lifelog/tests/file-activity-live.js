'use strict'

// 任务08-A 独立测试程序：在临时目录里做真实文件操作，观察文件活动识别结果。
//
// 用法：
//   node lifelog\tests\file-activity-live.js                  # 自带演示：临时 git 项目 + 脚本化操作
//   node lifelog\tests\file-activity-live.js --seconds 20      # 延长观察时间
//   node lifelog\tests\file-activity-live.js --dir D:\proj     # 监听真实项目目录（自己手动改文件）
//   node lifelog\tests\file-activity-live.js --dir D:\proj --window   # 同时接入真实前台窗口上下文
//
// 只读窗口信息，不启动 Electron、不读写数据库、不改 UI。

const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { FileActivityWatcher } = require('../files')

function argValue(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`)
  if (idx === -1) return fallback
  const next = process.argv[idx + 1]
  if (!next || next.startsWith('--')) return true
  return next
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const short = (v, n) => {
  const s = v === null || v === undefined ? '-' : String(v)
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

function initRepo(dir) {
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'live@example.com'])
  git(dir, ['config', 'user.name', 'Live Test'])
  fs.writeFileSync(path.join(dir, 'README.md'), '# live\n', 'utf8')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-q', '-m', 'init'])
}

function printActivity(a) {
  const time = new Date(a.ts).toISOString().slice(11, 23)
  const user = a.userLikely === null ? 'null' : a.userLikely ? 'yes ' : 'no  '
  console.log(
    `${time} ${a.action.padEnd(6)} ${short(a.relativePath, 26).padEnd(26)} ` +
      `app=${short(a.app, 12).padEnd(12)} branch=${short(a.gitBranch, 10).padEnd(10)} ` +
      `dirty=${String(a.gitDirty).padEnd(5)} user=${user} conf=${a.confidence.padEnd(6)} ` +
      `${a.reason} events=${a.eventCount}`
  )
}

async function runDemo(seconds) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'll-live-'))
  initRepo(dir)
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  const projectName = path.basename(dir)
  const branch = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])
  console.log(`临时项目: ${dir}`)
  console.log(`分支: ${branch}  项目名: ${projectName}\n`)

  const watcher = new FileActivityWatcher({
    roots: [dir],
    burstWindowMs: 1500 // 演示节奏快，缩短批量判定窗口
  })
  const seen = []
  watcher.on('activity', (a) => {
    seen.push(a)
    printActivity(a)
  })
  await watcher.start()

  try {
    // 1. 前台编辑器打开本项目 → 用户编辑
    watcher.setContext({
      app: 'vscode',
      category: 'coding',
      documentName: 'app.js',
      projectName,
      filePath: path.join(dir, 'src', 'app.js'),
      projectPath: dir,
      confidence: 'high'
    })
    console.log('--- 场景1：VS Code 在前台编辑本项目（应判为用户操作）')
    fs.writeFileSync(path.join(dir, 'src', 'app.js'), 'export const a = 1\n', 'utf8')
    await sleep(2000)

    // 2. 前台切到浏览器 → 同样的写文件动作应判为后台
    watcher.setContext({ app: 'edge', category: 'browsing', projectName: 'Example', projectPath: null })
    console.log('--- 场景2：前台是浏览器，文件却被写入（应判为后台程序写入）')
    fs.writeFileSync(path.join(dir, 'notes.md'), '# notes\n', 'utf8')
    await sleep(2000)

    // 3. 批量生成 → 批量写入
    watcher.setContext(null)
    console.log('--- 场景3：一次生成 8 个文件（应判为批量写入，不是用户编辑）')
    fs.mkdirSync(path.join(dir, 'generated'), { recursive: true })
    for (let i = 0; i < 8; i += 1) {
      fs.writeFileSync(path.join(dir, 'generated', `g-${i}.js`), `// ${i}\n`, 'utf8')
    }
    await sleep(1600)

    // 4. 被过滤目录的变化不应出现
    console.log('--- 场景4：写入 node_modules / dist（应被过滤，无输出）')
    fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8')
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'dist', 'bundle.js'), 'x', 'utf8')
    await sleep(800)

    // 5. 删除 → 用户删除（无上下文，保持不推测）
    console.log('--- 场景5：删除文件（无窗口上下文，userLikely 应为 null）')
    fs.unlinkSync(path.join(dir, 'notes.md'))
    await sleep(2000)

    const rest = Math.max(0, seconds * 1000 - 8400)
    if (rest > 0) await sleep(rest)
  } finally {
    await watcher.stop()
  }

  const byAction = seen.reduce((acc, a) => {
    acc[a.action] = (acc[a.action] || 0) + 1
    return acc
  }, {})
  const userTrue = seen.filter((a) => a.userLikely === true).length
  const userFalse = seen.filter((a) => a.userLikely === false).length
  const userNull = seen.filter((a) => a.userLikely === null).length
  const h = watcher.health()
  console.log('\n=== 汇总 ===')
  console.log(`活动 ${seen.length} 条：${JSON.stringify(byAction)}`)
  console.log(`用户操作 ${userTrue} / 后台写入 ${userFalse} / 无法判断 ${userNull}`)
  console.log(`过滤命中 ${h.ignored} 次，合并事件 ${h.merged} 次，批量标记 ${h.batches} 条，错误 ${h.errors}`)
  console.log(`识别出的项目根示例: ${short(seen[0] && seen[0].projectRoot, 60)}`)

  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (_) {
    console.log(`（临时目录未能删除，可手动清理: ${dir}）`)
  }
}

async function runWatch(dir, seconds, withWindow) {
  const root = path.resolve(dir)
  if (!fs.existsSync(root)) {
    console.error(`目录不存在: ${root}`)
    process.exitCode = 1
    return
  }
  const watcher = new FileActivityWatcher({ roots: [root] })
  watcher.on('activity', printActivity)
  await watcher.start()
  console.log(`监听中: ${root}（${seconds} 秒）`)

  let timer = null
  if (withWindow) {
    const { WindowProvider } = require('../collectors/window-provider')
    const { recognizeWindow } = require('../context')
    const provider = new WindowProvider()
    try {
      await provider.init()
    } catch (_) {
      /* 窗口 provider 不可用时保持无上下文 */
    }
    let lastKey = ''
    timer = setInterval(() => {
      const res = provider.sample()
      if (!res.ok || !res.window) return
      const ctx = recognizeWindow(res.window, { exePath: res.window.exePath })
      watcher.setContext(ctx)
      const key = `${ctx.app}/${ctx.category}/${ctx.projectName || '-'}`
      if (key !== lastKey) {
        lastKey = key
        console.log(`  [窗口] ${res.window.app} | ${res.window.title || '(无标题)'} → ${key}`)
      }
    }, 1500)
    timer.unref?.()
  }

  await sleep(seconds * 1000)
  if (timer) clearInterval(timer)
  await watcher.stop()
  console.log('监听已停止，无残留句柄')
}

async function main() {
  const seconds = Number(argValue('seconds', 12)) || 12
  const dir = argValue('dir', null)
  if (dir && typeof dir === 'string') {
    await runWatch(dir, seconds, Boolean(argValue('window', false)))
  } else {
    await runDemo(seconds)
  }
}

main().catch((e) => {
  console.error('运行异常:', e)
  process.exitCode = 1
})

