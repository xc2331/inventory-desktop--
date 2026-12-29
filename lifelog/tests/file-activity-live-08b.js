'use strict'
// 08-B 短时真实文件操作集成测试（临时验证脚本，运行后可删除）
// 用法：$env:ELECTRON_RUN_AS_NODE='1'; & ".\node_modules\electron\dist\electron.exe" lifelog\tests\file-activity-live-08b.js
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const { LifeLog } = require('../index')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
const quiet = { info() {}, debug() {}, warn: (...a) => console.log('[warn]', ...a), error: (...a) => console.log('[error]', ...a) }

;(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'll-live-'))
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'live@example.com'])
  git(dir, ['config', 'user.name', 'Live'])
  fs.writeFileSync(path.join(dir, 'README.md'), '# live\n', 'utf8')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-q', '-m', 'init'])
  console.log('[live] 临时仓库:', dir)

  const ll = new LifeLog({
    logger: quiet,
    pollIntervalMs: 1000,
    fileWatch: { roots: [dir], mergeWindowMs: 1200, burstWindowMs: 4000, burstThreshold: 6 }
  })
  const got = []
  ll.on('file-activity', (a) => {
    got.push(a)
    const branch = a.gitBranch ? `@${a.gitBranch}` : ''
    console.log(`[lifelog-file] ${a.action} ${a.relativePath} | ${a.projectName}${branch}${a.gitDirty ? '*' : ''} | user=${a.userLikely} ${a.confidence} | ${a.reason} | app=${a.app || '-'}/${a.appCategory || '-'}`)
  })
  await ll.start()
  console.log('[live] 当前窗口 context:', JSON.stringify(ll.contextAt(Date.now())))
  console.log('[live] 计划：新建 → 连续保存 3 次 → 原子保存 → 批量 8 个文件 → 删除 → node_modules 干扰')

  const app = path.join(dir, 'src', 'app.js')
  fs.mkdirSync(path.dirname(app), { recursive: true })
  fs.writeFileSync(app, '// v1\n', 'utf8')
  await sleep(400)
  for (let i = 2; i <= 4; i += 1) {
    fs.writeFileSync(app, `// v${i}\n`, 'utf8')
    await sleep(150)
  }
  await sleep(1600)
  fs.writeFileSync(app + '.tmp', '// atomic\n', 'utf8')
  fs.renameSync(app + '.tmp', app)
  await sleep(1600)
  for (let i = 0; i < 8; i += 1) fs.writeFileSync(path.join(dir, 'src', `gen-${i}.js`), `// ${i}\n`, 'utf8')
  await sleep(5000)
  fs.unlinkSync(path.join(dir, 'src', 'gen-0.js'))
  await sleep(1600)
  fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8')
  await sleep(2000)

  const health = ll.health()
  const byReason = {}
  const byUser = {}
  for (const a of got) {
    byReason[a.reason] = (byReason[a.reason] || 0) + 1
    const k = a.userLikely === null ? 'null' : String(a.userLikely)
    byUser[k] = (byUser[k] || 0) + 1
  }
  console.log('[live] 监听状态:', JSON.stringify({ roots: health.files.roots, paused: health.files.paused, gated: health.files.gated, ignored: health.files.ignored, merged: health.files.merged, activities: health.files.activities }))
  console.log('[live] 活动总数:', got.length)
  console.log('[live] 判定原因统计:', JSON.stringify(byReason))
  console.log('[live] 用户三态统计:', JSON.stringify(byUser))

  const before = got.length
  await ll.stop()
  fs.writeFileSync(path.join(dir, 'src', 'after-stop.js'), 'x', 'utf8')
  await sleep(1500)
  console.log(`[live] stop 后新增活动: ${got.length - before}（应为 0）`)

  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  process.exit(0)
})().catch((e) => {
  console.error('[live] 失败:', e)
  process.exit(1)
})
