'use strict'

// 任务05 单元测试：URL 纯函数层 + 采集编排层（不依赖真实浏览器，可用 node 直接跑）
// 运行：node lifelog\browser\tests\unit.js

const assert = require('assert')
const parse = require('../url-parse')
const { BrowserUrlCollector } = require('../url-collector')

let pass = 0
let fail = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    pass += 1
    console.log(`  ok   ${name}`)
  } catch (e) {
    fail += 1
    failures.push(`${name}: ${e.message}`)
    console.log(`  FAIL ${name} -> ${e.message}`)
  }
}

function section(title) {
  console.log(`\n== ${title} ==`)
}

// ---------------- 1. looksLikeUrl ----------------
section('looksLikeUrl')
check('完整 https URL', () => assert.strictEqual(parse.looksLikeUrl('https://example.com/a/b?x=1'), true))
check('裸域名', () => assert.strictEqual(parse.looksLikeUrl('example.com'), true))
check('localhost 带端口', () => assert.strictEqual(parse.looksLikeUrl('localhost:3000'), true))
check('IP 带端口和路径', () => assert.strictEqual(parse.looksLikeUrl('192.168.1.1:8080/x'), true))
check('含空格 => 不是 URL（用户在搜索）', () => assert.strictEqual(parse.looksLikeUrl('not a url'), false))
check('中文标题 => 不是 URL', () => assert.strictEqual(parse.looksLikeUrl('项目对比与迁移方案'), false))
check('单个单词 => 不是 URL', () => assert.strictEqual(parse.looksLikeUrl('github'), false))
check('内部页 edge://', () => assert.strictEqual(parse.looksLikeUrl('edge://settings'), true))
check('空串', () => assert.strictEqual(parse.looksLikeUrl(''), false))
check('非字符串', () => assert.strictEqual(parse.looksLikeUrl(null), false))

// ---------------- 2. normalizeUrl ----------------
section('normalizeUrl')
check('默认丢弃 query 与 fragment', () => {
  const n = parse.normalizeUrl('https://example.org/path?utm_source=x&id=42#frag')
  assert.strictEqual(n.url, 'https://example.org/path')
  assert.strictEqual(n.domain, 'example.org')
  assert.strictEqual(n.scheme, 'https')
  assert.strictEqual(n.internal, false)
})
check('keepQuery=true 保留 query 与 fragment', () => {
  const n = parse.normalizeUrl('https://example.org/path?a=1#f', { keepQuery: true })
  assert.strictEqual(n.url, 'https://example.org/path?a=1#f')
})
check('裸域名补 https', () => {
  const n = parse.normalizeUrl('example.com/x')
  assert.strictEqual(n.url, 'https://example.com/x')
  assert.strictEqual(n.origin, 'https://example.com')
})
check('内部页标记 internal 且 domain=null', () => {
  const n = parse.normalizeUrl('edge://settings/profiles')
  assert.strictEqual(n.internal, true)
  assert.strictEqual(n.domain, null)
  assert.strictEqual(n.scheme, 'edge')
})
check('搜索词返回 null', () => assert.strictEqual(parse.normalizeUrl('hello world'), null))
check('空值返回 null', () => assert.strictEqual(parse.normalizeUrl(null), null))
check('主机名统一小写', () => {
  const n = parse.normalizeUrl('https://WWW.Example.COM/A')
  assert.strictEqual(n.domain, 'www.example.com')
})
check('extractDomain', () => assert.strictEqual(parse.extractDomain('https://a.b.cn/x?y=1'), 'a.b.cn'))
check('extractDomain 非 URL', () => assert.strictEqual(parse.extractDomain('hello world'), null))

// ---------------- 3. browserKeyOf ----------------
section('browserKeyOf')
check('msedge.exe -> edge', () => assert.strictEqual(parse.browserKeyOf({ exePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' }), 'edge'))
check('chrome.exe -> chrome', () => assert.strictEqual(parse.browserKeyOf({ exePath: 'C:\\x\\chrome.exe' }), 'chrome'))
check('firefox.exe -> firefox', () => assert.strictEqual(parse.browserKeyOf({ exePath: 'C:\\x\\firefox.exe' }), 'firefox'))
check('brave.exe -> brave', () => assert.strictEqual(parse.browserKeyOf({ exePath: 'C:\\x\\brave.exe' }), 'brave'))
check('无 exePath 时用进程名兜底', () => assert.strictEqual(parse.browserKeyOf({ app: 'Microsoft Edge' }), 'edge'))
check('非浏览器 -> null', () => assert.strictEqual(parse.browserKeyOf({ app: 'Code', exePath: 'C:\\x\\Code.exe' }), null))
check('空输入 -> null', () => assert.strictEqual(parse.browserKeyOf({}), null))

// ---------------- 4. 隐私与标题 ----------------
section('privacy & title')
check('InPrivate 标题', () => assert.strictEqual(parse.isPrivateWindow('example.com - InPrivate - Microsoft Edge'), true))
check('无痕 标题', () => assert.strictEqual(parse.isPrivateWindow('示例 - 无痕模式'), true))
check('普通标题', () => assert.strictEqual(parse.isPrivateWindow('example.com - 个人 - Microsoft Edge'), false))
check('空标题', () => assert.strictEqual(parse.isPrivateWindow(null), false))
check('剥离 Edge 后缀与多标签提示', () => {
  assert.strictEqual(
    parse.pageTitleFromWindowTitle('项目对比与迁移方案 和另外 3 个页面 - 个人 - Microsoft Edge'),
    '项目对比与迁移方案'
  )
})
check('剥离 Chrome 后缀', () => assert.strictEqual(parse.pageTitleFromWindowTitle('GitHub - Google Chrome'), 'GitHub'))
check('剥离 Firefox 后缀', () => assert.strictEqual(parse.pageTitleFromWindowTitle('MDN - Mozilla Firefox'), 'MDN'))
check('无后缀原样返回', () => assert.strictEqual(parse.pageTitleFromWindowTitle('New tab'), 'New tab'))

// ---------------- 5. 采集编排 ----------------
// 假客户端：按顺序返回预置结果，记录调用次数
class FakeClient {
  constructor(results) {
    this.results = results && results.length ? results : [{ ok: true, value: 'https://example.com/' }]
    this.calls = 0
    this.hwnds = []
  }
  async start() {
    return { proto: 1, il: 'medium' }
  }
  async stop() {}
  async probe(hwnd) {
    this.calls += 1
    this.hwnds.push(hwnd)
    const r = this.results[Math.min(this.calls - 1, this.results.length - 1)]
    const ms = 12
    return typeof r === 'string' ? { ok: true, value: r, via: 'name', tries: 1, ms } : { ms, via: 'name', tries: 1, ...r }
  }
  health() {
    return { running: true, probes: this.calls }
  }
}

function mkSample(over = {}) {
  return {
    timestamp: Date.now(),
    app: 'Microsoft Edge',
    pid: 100,
    windowId: 200,
    title: 'example.com - 个人 - Microsoft Edge',
    url: null,
    filePath: null,
    projectPath: null,
    idleSeconds: null,
    state: 'active',
    source: 'event',
    quality: 'high',
    ...over
  }
}
const EDGE_EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const EDGE_META = { changed: true, exePath: EDGE_EXE }
const silent = { debug() {}, info() {}, warn() {}, error() {} }

async function collectorTests() {
  section('collector')

  // 非浏览器不探测
  {
    const client = new FakeClient()
    const c = new BrowserUrlCollector({ client, logger: silent })
    const rec = await c.handleWindowSample(mkSample({ app: 'Code', title: 'a.js - Code' }), { exePath: 'C:\\x\\Code.exe' })
    check('非浏览器窗口不探测', () => {
      assert.strictEqual(rec, null)
      assert.strictEqual(client.calls, 0)
    })
  }

  // 正常取到 URL，且 query 被丢弃
  {
    const client = new FakeClient(['https://example.com/p?x=1#f'])
    const c = new BrowserUrlCollector({ client, logger: silent })
    const rec = await c.handleWindowSample(mkSample(), EDGE_META)
    check('浏览器窗口取到 URL 并丢弃 query', () => {
      assert.strictEqual(client.calls, 1)
      assert.strictEqual(rec.url, 'https://example.com/p')
      assert.strictEqual(rec.domain, 'example.com')
      assert.strictEqual(rec.browser, 'edge')
      assert.strictEqual(rec.source, 'uia')
      assert.strictEqual(rec.quality, 'high')
      assert.strictEqual(rec.title, 'example.com')
    })
    check('产出的样本符合统一结构', () => {
      assert.strictEqual(rec.sample.url, 'https://example.com/p')
      assert.strictEqual(rec.sample.windowId, 200)
      assert.strictEqual(rec.sample.pid, 100)
      assert.ok(typeof rec.sample.timestamp === 'number')
    })
  }

  // keepQuery 打开
  {
    const client = new FakeClient(['https://example.com/p?x=1'])
    const c = new BrowserUrlCollector({ client, logger: silent, keepQuery: true })
    const rec = await c.handleWindowSample(mkSample(), EDGE_META)
    check('keepQuery=true 保留 query', () => assert.strictEqual(rec.url, 'https://example.com/p?x=1'))
  }

  // 去重窗口
  {
    const client = new FakeClient(['https://example.com/'])
    const c = new BrowserUrlCollector({ client, logger: silent })
    await c.handleWindowSample(mkSample(), EDGE_META)
    const rec2 = await c.handleWindowSample(mkSample(), EDGE_META)
    check('去重窗口内不重复探测', () => {
      assert.strictEqual(client.calls, 1)
      assert.strictEqual(rec2.url, 'https://example.com/')
      assert.strictEqual(c.health().deduped, 1)
    })
  }

  // 隐私窗口
  {
    const client = new FakeClient(['https://example.com/secret'])
    const c = new BrowserUrlCollector({ client, logger: silent })
    const rec = await c.handleWindowSample(mkSample({ title: 'example.com - InPrivate - Microsoft Edge' }), EDGE_META)
    check('隐私窗口不探测、url=null', () => {
      assert.strictEqual(client.calls, 0)
      assert.strictEqual(rec.url, null)
      assert.strictEqual(rec.private, true)
      assert.strictEqual(rec.source, 'private-window')
      assert.strictEqual(rec.title, 'example.com')
      assert.strictEqual(rec.quality, 'medium')
    })
  }

  // 内部页 / 搜索词
  {
    const client = new FakeClient(['edge://settings'])
    const c = new BrowserUrlCollector({ client, logger: silent })
    const rec = await c.handleWindowSample(mkSample(), EDGE_META)
    check('内部页 url=null, reason=internal-page', () => {
      assert.strictEqual(rec.url, null)
      assert.strictEqual(rec.reason, 'internal-page')
      assert.strictEqual(rec.source, 'uia')
      assert.strictEqual(rec.quality, 'low')
    })
  }
  {
    const client = new FakeClient(['not a url'])
    const c = new BrowserUrlCollector({ client, logger: silent })
    const rec = await c.handleWindowSample(mkSample(), EDGE_META)
    check('地址栏是搜索词 => url=null, reason=not-a-url', () => {
      assert.strictEqual(rec.url, null)
      assert.strictEqual(rec.reason, 'not-a-url')
    })
  }

  // 探测失败降级
  {
    const client = new FakeClient([{ ok: false, reason: 'no-edit', tries: 8, ms: 1100 }])
    const c = new BrowserUrlCollector({ client, logger: silent, retryOnTransient: false })
    const rec = await c.handleWindowSample(mkSample(), EDGE_META)
    check('探测失败 url=null, 保留标题, source=window-only', () => {
      assert.strictEqual(rec.url, null)
      assert.strictEqual(rec.source, 'window-only')
      assert.strictEqual(rec.reason, 'no-edit')
      assert.strictEqual(rec.title, 'example.com')
      assert.strictEqual(rec.probe.ok, false)
      assert.strictEqual(rec.quality, 'low')
    })
  }

  // 连续失败进入退避
  {
    const client = new FakeClient([{ ok: false, reason: 'no-edit' }])
    const c = new BrowserUrlCollector({ client, logger: silent, failureThreshold: 3, retryOnTransient: false })
    for (let i = 0; i < 3; i++) {
      await c.handleWindowSample(mkSample({ windowId: 300 + i, title: `t${i} - Microsoft Edge` }), EDGE_META)
    }
    const callsAfter3 = client.calls
    const rec = await c.handleWindowSample(mkSample({ windowId: 999, title: 'other - Microsoft Edge' }), EDGE_META)
    check('连续 3 次失败后进入退避，不再探测', () => {
      assert.strictEqual(callsAfter3, 3)
      assert.strictEqual(client.calls, 3)
      assert.strictEqual(rec.source, 'backoff')
      assert.strictEqual(rec.url, null)
      assert.ok(c.health().backoffMs > 0)
    })
  }

  // no-edit 是瞬时状态：延迟重试一次应能恢复
  {
    const client = new FakeClient([{ ok: false, reason: 'no-edit' }, 'https://example.com/back'])
    const c = new BrowserUrlCollector({ client, logger: silent, retryDelayMs: 5 })
    const rec = await c.handleWindowSample(mkSample(), EDGE_META)
    check('no-edit 瞬时失败后重试恢复', () => {
      assert.strictEqual(client.calls, 2)
      assert.strictEqual(rec.url, 'https://example.com/back')
      assert.strictEqual(rec.source, 'uia')
      assert.strictEqual(c.health().retried, 1)
    })
  }

  // 3 秒补查
  {
    const client = new FakeClient(['https://example.com/a', 'https://example.com/a', 'https://example.com/b'])
    const c = new BrowserUrlCollector({ client, logger: silent })
    c._started = true
    await c.handleWindowSample(mkSample(), EDGE_META)
    const before = c.recentRecords().length
    await c._recheck()
    check('补查 URL 未变 => 不产生新记录', () => {
      assert.strictEqual(client.calls, 2)
      assert.strictEqual(c.recentRecords().length, before)
      assert.strictEqual(c.health().rechecks, 1)
    })
    await c._recheck()
    check('补查 URL 变化 => 产生新记录', () => {
      assert.strictEqual(client.calls, 3)
      assert.ok(c.recentRecords().length > before)
      assert.strictEqual(c.recentRecords().slice(-1)[0].url, 'https://example.com/b')
    })
  }

  // 补查跳过隐私窗口
  {
    const client = new FakeClient(['https://example.com/x'])
    const c = new BrowserUrlCollector({ client, logger: silent })
    c._started = true
    await c.handleWindowSample(mkSample({ title: 'x - InPrivate - Microsoft Edge' }), EDGE_META)
    const calls = client.calls
    await c._recheck()
    check('补查跳过隐私窗口', () => assert.strictEqual(client.calls, calls))
  }

  // 订阅通道
  {
    const client = new FakeClient(['https://example.com/sub'])
    const c = new BrowserUrlCollector({ client, logger: silent })
    let got = 0
    const fakeLifelog = {
      listeners: [],
      onSample(h) {
        this.listeners.push(h)
        return () => {
          this.listeners = this.listeners.filter((x) => x !== h)
        }
      }
    }
    c.attach(fakeLifelog)
    c.on('record', () => (got += 1))
    await fakeLifelog.listeners[0](mkSample(), EDGE_META)
    check('attach 后可从窗口样本自动产出记录', () => {
      assert.strictEqual(got, 1)
      assert.strictEqual(c.recentRecords().slice(-1)[0].url, 'https://example.com/sub')
    })
  }
}

;(async () => {
  await collectorTests()
  console.log(`\n结果: pass=${pass} fail=${fail}`)
  if (fail) {
    console.log('失败项:')
    for (const f of failures) console.log('  - ' + f)
    process.exitCode = 1
  }
})()
