'use strict'

// 文件活动集成测试（任务08-B）：真实 chokidar + 真实临时 git 仓库 + 假窗口/状态底座。
// 运行：node lifelog/tests/file-activity-integration.test.js
//
// 覆盖：未配置目录不监听 / 真实写入产出活动 / 按事件时间关联窗口与状态 /
//       锁屏暂停与恢复 / 空闲判为后台 / 退出后不再产生活动

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { EventEmitter } = require('events')

const { LifeLog } = require('../index')
const { STATES } = require('../activity-sample')

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'll-int-'))
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  fs.writeFileSync(path.join(dir, 'README.md'), '# test\n', 'utf8')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-q', '-m', 'init'])
  return dir
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (_) {
    /* 清理失败不影响结论 */
  }
}

function waitFor(fn, timeoutMs = 6000) {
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

/** 假窗口底座：标题可切换，用来模拟“保存后用户切走窗口” */
class FakeProvider {
  constructor() {
    this.ready = false
    this.calls = 0
    this.title = ''
    this.app = 'Code'
    this.exePath = 'C:\\fake\\Microsoft VS Code\\Code.exe'
  }

  async init() {
    this.ready = true
  }

  setWindow(app, title, exePath) {
    this.app = app
    this.title = title
    if (exePath) this.exePath = exePath
  }

  sample() {
    this.calls += 1
    return {
      ok: true,
      ts: Date.now(),
      window: {
        app: this.app,
        pid: 4321,
        windowId: 200 + this.calls,
        title: this.title,
        exePath: this.exePath
      }
    }
  }

  health() {
    return { ready: this.ready }
  }
}

class FakeWatcher extends EventEmitter {
  async start() {}
  async stop() {}
  health() {
    return { started: true }
  }
}

/** 假 IdleProvider：push 一次状态采样，驱动 LifeLog 的门控与状态历史 */
class FakeIdle extends EventEmitter {
  constructor() {
    super()
    this._state = STATES.ACTIVE
  }

  async start() {
    this.push(STATES.ACTIVE, 'power-monitor:startup')
  }

  async stop() {}

  health() {
    return { state: this._state }
  }

  push(state, source) {
    const ts = Date.now()
    const sample = {
      timestamp: ts,
      state,
      idleSeconds: state === STATES.IDLE ? 300 : 1,
      source: source || 'power-monitor:poll',
      stateSince: ts - 1000,
      awaySince: state === STATES.IDLE ? ts - 300000 : null
    }
    this._state = state
    this.emit('sample', sample, {
      previousState: null,
      changed: true,
      stateSince: sample.stateSince,
      awaySince: sample.awaySince,
      detectedAt: ts,
      idleSeconds: sample.idleSeconds,
      source: sample.source,
      degraded: false,
      backdatedMs: 0
    })
    return sample
  }
}

/** 起一个真实 LifeLog（文件监听走真 chokidar），返回收集到的文件活动 */
async function makeLifeLog({ roots, provider, idle }) {
  const lifelog = new LifeLog({
    provider,
    watcher: new FakeWatcher(),
    idle,
    logger: quiet,
    pollIntervalMs: 60,
    fileWatch: {
      roots,
      mergeWindowMs: 150,
      burstWindowMs: 1200,
      burstThreshold: 8
    }
  })
  const activities = []
  lifelog.on('file-activity', (a) => activities.push(a))
  await lifelog.start()
  return { lifelog, activities }
}

async function main() {
  await test('配置：未配置监听目录时不创建文件监听（不扫全盘）', async () => {
    const provider = new FakeProvider()
    provider.setWindow('Code', 'untitled - Visual Studio Code')
    const idle = new FakeIdle()
    const lifelog = new LifeLog({
      provider,
      watcher: new FakeWatcher(),
      idle,
      logger: quiet,
      pollIntervalMs: 60,
      fileWatch: { roots: [] }
    })
    assert.strictEqual(lifelog.fileWatcher, null, '默认空列表不得创建监听器')
    await lifelog.start()
    assert.strictEqual(lifelog.health().files, null)
    await lifelog.stop()
  })

  await test('真实写入：产出文件活动，并带项目根、分支与相对路径', async () => {
    const dir = makeRepo()
    const provider = new FakeProvider()
    provider.setWindow('Code', `${path.join(dir, 'main.js')} - Visual Studio Code`)
    const idle = new FakeIdle()
    const { lifelog, activities } = await makeLifeLog({ roots: [dir], provider, idle })
    try {
      assert.ok(lifelog.fileWatcher, '配置了目录应创建监听器')
      const file = path.join(dir, 'main.js')
      fs.writeFileSync(file, '// v1\n', 'utf8')
      const act = await waitFor(() => activities.find((a) => a.filePath === file))
      assert.ok(act, '真实写入应产出一条文件活动')
      assert.strictEqual(act.action, 'create')
      assert.strictEqual(act.relativePath, 'main.js')
      assert.strictEqual(act.projectName, path.basename(dir))
      assert.ok(act.gitBranch, '应识别出当前分支')
      assert.strictEqual(act.gitDirty, true)
      assert.strictEqual(act.appCategory, 'coding')
      assert.strictEqual(act.userLikely, true)
      assert.strictEqual(act.reason, 'foreground-document')
    } finally {
      await lifelog.stop()
      cleanup(dir)
    }
  })

  await test('上下文按事件时间关联：切到浏览器后再保存，不用旧窗口解释新写入', async () => {
    const dir = makeRepo()
    const file = path.join(dir, 'note.js')
    fs.writeFileSync(file, '// base\n', 'utf8')
    const provider = new FakeProvider()
    provider.setWindow('Code', `${file} - Visual Studio Code`)
    const idle = new FakeIdle()
    const { lifelog, activities } = await makeLifeLog({ roots: [dir], provider, idle })
    try {
      // 第一段：前台是编辑器
      fs.writeFileSync(file, '// v1\n', 'utf8')
      const first = await waitFor(() => activities.find((a) => a.reason === 'foreground-document'))
      assert.ok(first, '编辑器前台保存应判为用户操作')

      // 切到浏览器并等一个采样周期，让上下文历史更新
      provider.setWindow('msedge', 'Bing - Microsoft Edge', 'C:\\fake\\msedge.exe')
      await sleep(300)
      activities.length = 0
      fs.writeFileSync(file, '// v2\n', 'utf8')
      const second = await waitFor(() => activities.find((a) => a.filePath === file))
      assert.ok(second, '第二次写入应产出活动')
      assert.strictEqual(second.reason, 'project-mismatch')
      assert.strictEqual(second.userLikely, false, '前台浏览器时应判为后台写入')
      assert.strictEqual(second.appCategory, 'browsing')
    } finally {
      await lifelog.stop()
      cleanup(dir)
    }
  })

  await test('过期上下文：事件时间早于所有窗口记录时不做关联（不猜）', async () => {
    const dir = makeRepo()
    const file = path.join(dir, 'old.js')
    fs.writeFileSync(file, '// old\n', 'utf8')
    const provider = new FakeProvider()
    provider.setWindow('Code', `${file} - Visual Studio Code`)
    const idle = new FakeIdle()
    const { lifelog, activities } = await makeLifeLog({ roots: [dir], provider, idle })
    try {
      // 把修改时间改到 5 分钟前：此时窗口历史里还没有任何记录
      const past = (Date.now() - 5 * 60 * 1000) / 1000
      fs.utimesSync(file, past, past)
      const act = await waitFor(() => activities.find((a) => a.filePath === file))
      assert.ok(act, '文件变化应被记录')
      assert.strictEqual(act.reason, 'no-window-context')
      assert.strictEqual(act.userLikely, null)
    } finally {
      await lifelog.stop()
      cleanup(dir)
    }
  })

  await test('锁屏暂停：暂停期间不产生活动，解锁后恢复记录', async () => {
    const dir = makeRepo()
    const provider = new FakeProvider()
    provider.setWindow('Code', `${path.join(dir, 'a.js')} - Visual Studio Code`)
    const idle = new FakeIdle()
    const { lifelog, activities } = await makeLifeLog({ roots: [dir], provider, idle })
    try {
      idle.push(STATES.LOCKED, 'power-monitor:lock')
      assert.strictEqual(lifelog.gate().suspended, true)
      assert.strictEqual(lifelog.fileWatcher.health().paused, true)
      fs.writeFileSync(path.join(dir, 'locked.js'), 'x', 'utf8')
      await sleep(600)
      assert.strictEqual(activities.length, 0, '锁屏期间不得产生活动')

      idle.push(STATES.ACTIVE, 'power-monitor:unlock')
      assert.strictEqual(lifelog.fileWatcher.health().paused, false)
      const file = path.join(dir, 'unlocked.js')
      fs.writeFileSync(file, 'x', 'utf8')
      const act = await waitFor(() => activities.find((a) => a.filePath === file))
      assert.ok(act, '解锁后应恢复记录')
    } finally {
      await lifelog.stop()
      cleanup(dir)
    }
  })

  await test('空闲：文件活动照常记录，但判为后台写入（user-away）', async () => {
    const dir = makeRepo()
    const provider = new FakeProvider()
    provider.setWindow('Code', `${path.join(dir, 'b.js')} - Visual Studio Code`)
    const idle = new FakeIdle()
    const { lifelog, activities } = await makeLifeLog({ roots: [dir], provider, idle })
    try {
      idle.push(STATES.IDLE, 'power-monitor:poll')
      assert.strictEqual(lifelog.gate().suspended, false, 'idle 不暂停监听')
      const file = path.join(dir, 'idle-write.js')
      fs.writeFileSync(file, 'x', 'utf8')
      const act = await waitFor(() => activities.find((a) => a.filePath === file))
      assert.ok(act, 'idle 期间仍保留真实文件变化')
      assert.strictEqual(act.userLikely, false)
      assert.strictEqual(act.reason, 'user-away')
    } finally {
      await lifelog.stop()
      cleanup(dir)
    }
  })

  await test('退出：stop 之后写文件不再产生活动', async () => {
    const dir = makeRepo()
    const provider = new FakeProvider()
    provider.setWindow('Code', `${path.join(dir, 'c.js')} - Visual Studio Code`)
    const idle = new FakeIdle()
    const { lifelog, activities } = await makeLifeLog({ roots: [dir], provider, idle })
    const before = activities.length
    await lifelog.stop()
    fs.writeFileSync(path.join(dir, 'after-stop.js'), 'x', 'utf8')
    await sleep(700)
    assert.strictEqual(activities.length, before, '停止后不得再有文件活动')
    cleanup(dir)
  })

  const passed = results.filter((r) => r.ok).length
  console.log(`\n文件活动集成测试：${passed}/${results.length} 通过`)
  if (passed !== results.length) process.exitCode = 1
}

main().catch((e) => {
  console.error('集成测试异常:', e)
  process.exitCode = 1
})
