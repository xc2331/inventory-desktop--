'use strict'

// 任务08-A 自动化测试：文件活动识别与项目关联。
// 全部在系统临时目录里建真实仓库、做真实文件操作、调真实 git CLI。
//
// 运行：node lifelog\tests\file-activity.test.js

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const {
  normalizePath,
  pathKey,
  isInside,
  rootOf,
  relativePath,
  isIgnoredPath
} = require('../files/path-rules')
const { GitProject } = require('../files/git-project')
const { FileActivityWatcher, judgeUserLikely } = require('../files')

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const ACTIVITY_KEYS = [
  'ts',
  'updatedAt',
  'action',
  'filePath',
  'relativePath',
  'fileName',
  'ext',
  'projectRoot',
  'projectName',
  'gitBranch',
  'gitDirty',
  'app',
  'appCategory',
  'userLikely',
  'confidence',
  'reason',
  'eventCount'
]

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS  ${name}`)
  } catch (e) {
    results.push({ name, ok: false, error: e })
    console.log(`FAIL  ${name}: ${e && e.message}`)
  }
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

function tempDir(prefix = 'll-files-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function initRepo(dir) {
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  fs.writeFileSync(path.join(dir, 'README.md'), '# test\n', 'utf8')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-q', '-m', 'init'])
  return git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (_) {
    /* 临时目录清理失败不影响结论 */
  }
}

function waitFor(fn, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const tick = () => {
      let v = null
      try {
        v = fn()
      } catch (_) {
        v = null
      }
      if (v) return resolve(v)
      if (Date.now() - t0 > timeoutMs) return resolve(null)
      setTimeout(tick, 20)
    }
    tick()
  })
}

function makeWatcher(roots, extra = {}) {
  const watcher = new FileActivityWatcher({
    roots,
    logger: quiet,
    mergeWindowMs: 150,
    burstWindowMs: 1500,
    burstThreshold: 4,
    awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
    ...extra
  })
  const activities = []
  watcher.on('activity', (a) => activities.push(a))
  return { watcher, activities }
}

/** 起一个监听器 + 临时仓库，用完自动清理 */
async function withRepo(fn, { context = undefined, gitRepo = true } = {}) {
  const dir = tempDir()
  let branch = null
  if (gitRepo) branch = initRepo(dir)
  const { watcher, activities } = makeWatcher([dir])
  if (context !== undefined) watcher.setContext(context)
  await watcher.start()
  try {
    await fn({ dir, branch, watcher, activities })
  } finally {
    await watcher.stop()
    cleanup(dir)
  }
}

async function expectActivity(activities, predicate) {
  return waitFor(() => activities.find(predicate), 5000)
}

async function main() {
  // ---------- 纯函数：过滤与路径 ----------
  await test('过滤规则：忽略 .git / node_modules / 构建产物 / 临时文件', () => {
    const root = 'C:\\proj'
    assert.strictEqual(isIgnoredPath('C:\\proj\\src\\index.js', root), false)
    assert.strictEqual(isIgnoredPath('C:\\proj\\.git\\config', root), true)
    assert.strictEqual(isIgnoredPath('C:\\proj\\node_modules\\react\\index.js', root), true)
    assert.strictEqual(isIgnoredPath('C:\\proj\\dist\\app.js', root), true)
    assert.strictEqual(isIgnoredPath('C:\\proj\\build\\out.exe', root), true)
    assert.strictEqual(isIgnoredPath('C:\\proj\\release-v206\\a.asar', root), true)
    assert.strictEqual(isIgnoredPath('C:\\proj\\src\\a.tmp', root), true)
    assert.strictEqual(isIgnoredPath('C:\\proj\\~$报告.docx', root), true)
    assert.strictEqual(isIgnoredPath('C:\\proj\\debug.log', root), true)
    assert.strictEqual(isIgnoredPath('C:\\proj\\Thumbs.db', root), true)
  })

  await test('过滤规则：监听根本身位于 Temp 目录时不误杀整棵树', () => {
    const root = 'C:\\Users\\4070\\AppData\\Local\\Temp\\ll-files-abc'
    assert.strictEqual(isIgnoredPath(root + '\\src\\index.js', root), false)
    assert.strictEqual(isIgnoredPath(root + '\\node_modules\\x.js', root), true)
  })

  await test('路径工具：分隔符/大小写/包含关系', () => {
    assert.strictEqual(normalizePath('C:/a/b/'), 'C:\\a\\b')
    assert.strictEqual(relativePath('C:\\p', 'C:\\p\\src\\a.js'), 'src\\a.js')
    assert.strictEqual(isInside('C:\\p', 'C:\\p2\\a.js'), false)
    assert.strictEqual(isInside('C:\\p', 'C:\\p\\src\\a.js'), true)
    assert.strictEqual(rootOf(['C:\\p', 'C:\\p2'], 'C:\\p2\\a\\b.txt'), 'C:\\p2')
    if (process.platform === 'win32') {
      assert.strictEqual(pathKey('C:\\A\\B'), 'c:\\a\\b')
    }
  })

  // ---------- Git 识别 ----------
  await test('Git：识别仓库根、分支与文件变更状态', async () => {
    const dir = tempDir()
    try {
      const branch = initRepo(dir)
      const file = path.join(dir, 'src', 'main.js')
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
      fs.writeFileSync(file, 'console.log(1)\n', 'utf8')

      const g = new GitProject({ logger: quiet })
      const info = await g.infoFor(file)
      assert.strictEqual(pathKey(info.root), pathKey(dir), '仓库根应与临时仓库一致')
      assert.strictEqual(info.branch, branch)
      assert.strictEqual(info.dirty, true, '新文件应是未提交状态')
      assert.strictEqual(info.repoName, path.basename(dir))

      git(dir, ['add', '.'])
      git(dir, ['commit', '-q', '-m', 'add main'])
      g.clearCache()
      const after = await g.infoFor(file)
      assert.strictEqual(after.dirty, false, '提交后应是干净状态')
    } finally {
      cleanup(dir)
    }
  })

  await test('Git：非仓库目录返回 null，不抛错', async () => {
    const dir = tempDir()
    try {
      const file = path.join(dir, 'note.txt')
      fs.writeFileSync(file, 'x', 'utf8')
      const g = new GitProject({ logger: quiet })
      const info = await g.infoFor(file)
      assert.strictEqual(info.root, null)
      assert.strictEqual(info.branch, null)
      assert.strictEqual(info.dirty, null)
    } finally {
      cleanup(dir)
    }
  })

  // ---------- 真实监听 ----------
  await test('监听：新建文件产出 create，并带项目信息', async () => {
    await withRepo(async ({ dir, branch, activities }) => {
      const file = path.join(dir, 'src', 'app.js')
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
      fs.writeFileSync(file, 'const a = 1\n', 'utf8')

      const act = await expectActivity(activities, (a) => a.filePath === file)
      assert.ok(act, '应产出一条活动')
      assert.strictEqual(act.action, 'create')
      assert.strictEqual(act.fileName, 'app.js')
      assert.strictEqual(act.ext, '.js')
      assert.strictEqual(act.relativePath, 'src\\app.js')
      assert.strictEqual(pathKey(act.projectRoot), pathKey(dir))
      assert.strictEqual(act.projectName, path.basename(dir))
      assert.strictEqual(act.gitBranch, branch)
      assert.strictEqual(act.gitDirty, true)
      assert.ok(act.eventCount >= 1)
    })
  })

  await test('监听：修改文件产出 change，删除产出 delete', async () => {
    await withRepo(async ({ dir, activities }) => {
      const file = path.join(dir, 'doc.txt')
      fs.writeFileSync(file, 'v1', 'utf8')
      await expectActivity(activities, (a) => a.filePath === file && a.action === 'create')

      fs.writeFileSync(file, 'v2', 'utf8')
      const changed = await expectActivity(activities, (a) => a.filePath === file && a.action === 'change')
      assert.ok(changed, '修改应产出 change')

      fs.unlinkSync(file)
      const removed = await expectActivity(activities, (a) => a.filePath === file && a.action === 'delete')
      assert.ok(removed, '删除应产出 delete')
    })
  })

  await test('监听：同一个文件连续写入只产出一条（事件合并）', async () => {
    await withRepo(async ({ dir, activities }) => {
      const file = path.join(dir, 'burst.txt')
      fs.writeFileSync(file, '1', 'utf8')
      await sleep(20)
      fs.writeFileSync(file, '2', 'utf8')
      await sleep(20)
      fs.writeFileSync(file, '3', 'utf8')

      const act = await expectActivity(activities, (a) => a.filePath === file)
      assert.ok(act)
      await sleep(500)
      const same = activities.filter((a) => a.filePath === file)
      assert.strictEqual(same.length, 1, '同一合并窗口内只应有一条')
      assert.ok(act.eventCount >= 1)
    })
  })

  await test('监听：删除后立刻重建按“修改”处理（编辑器原子保存）', async () => {
    const dir = tempDir()
    const branch = initRepo(dir)
    assert.ok(branch)
    const { watcher, activities } = makeWatcher([dir], { mergeWindowMs: 600 })
    await watcher.start()
    try {
      const file = path.join(dir, 'atomic.txt')
      fs.writeFileSync(file, 'old', 'utf8')
      await expectActivity(activities, (a) => a.filePath === file)
      const before = activities.length

      // 编辑器常见的“先删后写”，合并后不应被记成删除
      fs.unlinkSync(file)
      fs.writeFileSync(file, 'new', 'utf8')

      const act = await waitFor(
        () => activities.slice(before).find((a) => a.filePath === file),
        5000
      )
      assert.ok(act, '应产出一条活动')
      assert.notStrictEqual(act.action, 'delete', '文件最终存在，不能记成删除')
      assert.ok(fs.existsSync(file))
    } finally {
      await watcher.stop()
      cleanup(dir)
    }
  })

  await test('过滤生效：node_modules 与 .git 内的变化不产生活动', async () => {
    await withRepo(async ({ dir, activities, watcher }) => {
      fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8')
      fs.writeFileSync(path.join(dir, '.git', 'junk.txt'), 'x', 'utf8')
      fs.mkdirSync(path.join(dir, 'dist'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'dist', 'bundle.js'), 'x', 'utf8')
      await sleep(800)
      assert.strictEqual(activities.length, 0, '被过滤目录不应产生活动')
      assert.ok(watcher.health().ignored >= 0)
    })
  })

  // ---------- 用户操作 vs 后台写入 ----------
  await test('上下文关联：前台编辑器且项目一致 → userLikely=true / high', async () => {
    const dir = tempDir()
    initRepo(dir)
    const { watcher, activities } = makeWatcher([dir])
    watcher.setContext({
      app: 'vscode',
      category: 'coding',
      documentName: 'main.js',
      projectName: path.basename(dir),
      filePath: path.join(dir, 'main.js'),
      projectPath: dir,
      confidence: 'high'
    })
    await watcher.start()
    try {
      const file = path.join(dir, 'main.js')
      fs.writeFileSync(file, 'let a = 1\n', 'utf8')
      const act = await expectActivity(activities, (a) => a.filePath === file)
      assert.ok(act)
      assert.strictEqual(act.userLikely, true)
      assert.strictEqual(act.confidence, 'high')
      assert.strictEqual(act.reason, 'foreground-document')
      assert.strictEqual(act.app, 'vscode')
      assert.strictEqual(act.appCategory, 'coding')
    } finally {
      await watcher.stop()
      cleanup(dir)
    }
  })

  await test('上下文关联：前台是浏览器 → 判为后台写入', async () => {
    const dir = tempDir()
    initRepo(dir)
    const { watcher, activities } = makeWatcher([dir])
    watcher.setContext({ app: 'edge', category: 'browsing', projectPath: dir, projectName: path.basename(dir) })
    await watcher.start()
    try {
      const file = path.join(dir, 'bg.txt')
      fs.writeFileSync(file, 'x', 'utf8')
      const act = await expectActivity(activities, (a) => a.filePath === file)
      assert.ok(act)
      assert.strictEqual(act.userLikely, false)
      assert.strictEqual(act.reason, 'foreground-browser')
      assert.strictEqual(act.confidence, 'low')
    } finally {
      await watcher.stop()
      cleanup(dir)
    }
  })

  await test('上下文关联：项目对不上 → project-mismatch', async () => {
    const dir = tempDir()
    initRepo(dir)
    const { watcher, activities } = makeWatcher([dir])
    watcher.setContext({ app: 'Code', category: 'coding', projectPath: 'C:\\other\\another-repo', projectName: 'another-repo' })
    await watcher.start()
    try {
      const file = path.join(dir, 'mismatch.txt')
      fs.writeFileSync(file, 'x', 'utf8')
      const act = await expectActivity(activities, (a) => a.filePath === file)
      assert.strictEqual(act.userLikely, false)
      assert.strictEqual(act.reason, 'project-mismatch')
    } finally {
      await watcher.stop()
      cleanup(dir)
    }
  })

  await test('上下文关联：没有窗口上下文 → userLikely=null，不推测', async () => {
    await withRepo(async ({ dir, activities }) => {
      const file = path.join(dir, 'nocontext.txt')
      fs.writeFileSync(file, 'x', 'utf8')
      const act = await expectActivity(activities, (a) => a.filePath === file)
      assert.strictEqual(act.userLikely, null)
      assert.strictEqual(act.reason, 'no-window-context')
      assert.strictEqual(act.app, null)
      assert.strictEqual(act.appCategory, null)
    })
  })

  await test('批量写入：只降置信度，不把批量直接认定为后台操作', async () => {
    // 场景一：没有窗口上下文 → 三态保持 null，但仍标注 batch-write
    await withRepo(async ({ dir, activities }) => {
      for (let i = 0; i < 8; i += 1) {
        fs.writeFileSync(path.join(dir, `gen-${i}.js`), `// ${i}\n`, 'utf8')
      }
      const batch = await waitFor(() => activities.find((a) => a.reason === 'batch-write'), 6000)
      assert.ok(batch, '应至少有一条被判为批量写入')
      assert.strictEqual(batch.userLikely, null, '没有上下文时不推测用户操作')
      assert.strictEqual(batch.confidence, 'low')
    })

    // 场景二：前台就是该项目的编辑器 → 批量写入仍可能是用户操作，只是置信度降低
    await withRepo(async ({ dir, watcher, activities }) => {
      watcher.setContext({
        app: 'Code',
        category: 'coding',
        projectPath: dir,
        projectName: path.basename(dir)
      })
      for (let i = 0; i < 8; i += 1) {
        fs.writeFileSync(path.join(dir, `bulk-${i}.js`), `// ${i}\n`, 'utf8')
      }
      const batch = await waitFor(() => activities.find((a) => a.reason === 'batch-write'), 6000)
      assert.ok(batch, '应至少有一条被判为批量写入')
      assert.strictEqual(batch.userLikely, true, '批量写入不直接认定为后台操作')
      assert.strictEqual(batch.confidence, 'low')
    })
  })

  await test('判定函数：离开状态优先，批量只降置信度', () => {
    const base = { filePath: 'C:\\p\\a.js', projectRoot: 'C:\\p', projectName: 'p', action: 'change' }
    assert.strictEqual(judgeUserLikely({ ...base, ctx: null, batch: false }).userLikely, null)
    assert.strictEqual(
      judgeUserLikely({ ...base, ctx: { category: 'terminal', projectPath: 'C:\\p' }, batch: false }).reason,
      'foreground-terminal'
    )
    const batchCoding = judgeUserLikely({ ...base, ctx: { category: 'coding', projectPath: 'C:\\p' }, batch: true })
    assert.strictEqual(batchCoding.reason, 'batch-write')
    assert.strictEqual(batchCoding.userLikely, true, '批量写入不再直接判为后台')
    assert.strictEqual(batchCoding.confidence, 'low')
    // 锁屏/空闲优先于批量：这时的写入是程序在跑
    const away = judgeUserLikely({
      ...base,
      ctx: { category: 'coding', projectPath: 'C:\\p' },
      activityState: 'locked',
      batch: true
    })
    assert.strictEqual(away.reason, 'user-away')
    assert.strictEqual(away.userLikely, false)
  })

  await test('活动状态：空闲/锁屏期间的文件变化判为后台写入', async () => {
    const dir = tempDir()
    initRepo(dir)
    const { watcher, activities } = makeWatcher([dir], { stateAt: () => 'idle' })
    await watcher.start()
    try {
      const file = path.join(dir, 'away.txt')
      fs.writeFileSync(file, 'x', 'utf8')
      const act = await expectActivity(activities, (a) => a.filePath === file)
      assert.ok(act)
      assert.strictEqual(act.userLikely, false)
      assert.strictEqual(act.reason, 'user-away')
      assert.strictEqual(act.confidence, 'low')
    } finally {
      await watcher.stop()
      cleanup(dir)
    }
  })

  await test('按事件时间关联：用文件修改时刻的上下文，而不是事件到达时的窗口', async () => {
    const dir = tempDir()
    initRepo(dir)
    const cutoff = Date.now()
    // 更早的修改 → 编辑器；之后的窗口 → 浏览器
    const contextAt = (ts) =>
      ts < cutoff
        ? { app: 'Code', category: 'coding', projectPath: dir, projectName: path.basename(dir) }
        : { app: 'edge', category: 'browsing', projectPath: dir, projectName: path.basename(dir) }
    const { watcher, activities } = makeWatcher([dir], { contextAt })
    await watcher.start()
    try {
      const file = path.join(dir, 'past-save.js')
      fs.writeFileSync(file, '// v1\n', 'utf8')
      // 把修改时间改到 10 秒前：模拟“保存后用户已经切走窗口”
      const past = (cutoff - 10000) / 1000
      fs.utimesSync(file, past, past)
      const act = await expectActivity(activities, (a) => a.filePath === file && a.reason === 'foreground-editor')
      assert.ok(act, '应按修改时刻的编辑器上下文归因')
      assert.strictEqual(act.app, 'Code')
      assert.strictEqual(act.userLikely, true)
    } finally {
      await watcher.stop()
      cleanup(dir)
    }
  })

  await test('暂停与恢复：暂停期间不产出，恢复后正常记录', async () => {
    const dir = tempDir()
    initRepo(dir)
    const { watcher, activities } = makeWatcher([dir])
    await watcher.start()
    try {
      watcher.pause('locked')
      assert.strictEqual(watcher.health().paused, true)
      fs.writeFileSync(path.join(dir, 'while-paused.txt'), 'x', 'utf8')
      await sleep(600)
      assert.strictEqual(activities.length, 0, '暂停期间不得产生活动')

      watcher.resume()
      assert.strictEqual(watcher.health().paused, false)
      const file = path.join(dir, 'after-resume.txt')
      fs.writeFileSync(file, 'x', 'utf8')
      const act = await expectActivity(activities, (a) => a.filePath === file)
      assert.ok(act, '恢复后应继续记录')
    } finally {
      await watcher.stop()
      cleanup(dir)
    }
  })

  // ---------- 非 git 目录 ----------
  await test('非 git 目录：项目根退回监听根，分支与状态为 null', async () => {
    await withRepo(
      async ({ dir, activities }) => {
        const file = path.join(dir, 'plain.txt')
        fs.writeFileSync(file, 'x', 'utf8')
        const act = await expectActivity(activities, (a) => a.filePath === file)
        assert.strictEqual(pathKey(act.projectRoot), pathKey(dir))
        assert.strictEqual(act.gitBranch, null)
        assert.strictEqual(act.gitDirty, null)
      },
      { gitRepo: false }
    )
  })

  // ---------- 输出契约 ----------
  await test('输出契约：固定 17 个字段，且不含文件内容', async () => {
    await withRepo(async ({ dir, activities }) => {
      const file = path.join(dir, 'contract.txt')
      fs.writeFileSync(file, 'secret-content-should-not-appear', 'utf8')
      const act = await expectActivity(activities, (a) => a.filePath === file)
      assert.deepStrictEqual(Object.keys(act), ACTIVITY_KEYS)
      assert.strictEqual(Object.prototype.hasOwnProperty.call(act, 'content'), false)
      assert.strictEqual(JSON.stringify(act).includes('secret-content-should-not-appear'), false)
    })
  })

  // ---------- 退出清理 ----------
  await test('退出清理：stop 后不再产生活动，定时器清空', async () => {
    const dir = tempDir()
    initRepo(dir)
    const { watcher, activities } = makeWatcher([dir])
    await watcher.start()
    const file = path.join(dir, 'before-stop.txt')
    fs.writeFileSync(file, 'x', 'utf8')
    await expectActivity(activities, (a) => a.filePath === file)

    await watcher.stop()
    const frozen = activities.length
    fs.writeFileSync(path.join(dir, 'after-stop.txt'), 'x', 'utf8')
    await sleep(700)
    assert.strictEqual(activities.length, frozen, 'stop 后不得再产出')
    assert.strictEqual(watcher.health().pending, 0)
    cleanup(dir)
  })

  await test('启动校验：目录不存在时抛出明确错误', async () => {
    const watcher = new FileActivityWatcher({
      roots: [path.join(os.tmpdir(), 'll-files-not-exist-' + Date.now())],
      logger: quiet
    })
    let threw = false
    try {
      await watcher.start()
    } catch (e) {
      threw = /没有可监听的目录/.test(e.message)
    }
    assert.strictEqual(threw, true)
    await watcher.stop()
  })

  const passed = results.filter((r) => r.ok).length
  console.log(`\n文件活动测试：${passed}/${results.length} 通过`)
  if (passed !== results.length) {
    process.exitCode = 1
    setTimeout(() => process.exit(1), 300).unref()
  }
}

main().catch((e) => {
  console.error('测试运行异常:', e)
  process.exitCode = 1
})
