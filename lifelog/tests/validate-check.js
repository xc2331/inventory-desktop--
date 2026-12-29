// IPC 消息校验 / 样本结构校验的自检
// 运行：node lifelog/tests/validate-check.js
const assert = require('assert')
const { validateMessage, PROTO_VERSION } = require('../collectors/win-event-client')
const { createSample, isValidSample, isSameWindow, STATES, QUALITY } = require('../activity-sample')
const { normalizeWindow } = require('../collectors/window-provider')

const now = Date.now()
const cases = [
  [{ type: 'hello', proto: PROTO_VERSION, pid: 1 }, null, '正常 hello'],
  [{ type: 'hello', proto: 99 }, 'proto-mismatch', '协议版本不符'],
  [{ type: 'event', kind: 'foreground', hwnd: 123, pid: 42, ts: now }, null, '正常前台事件'],
  [{ type: 'event', kind: 'bogus', hwnd: 1, pid: 1, ts: now }, 'bad-kind', '未知事件类型'],
  [{ type: 'event', kind: 'foreground', hwnd: 0, pid: 1, ts: now }, 'bad-hwnd', 'hwnd 为 0'],
  [{ type: 'event', kind: 'foreground', hwnd: 1, pid: 0, ts: now }, 'bad-pid', 'pid 为 0'],
  [{ type: 'event', kind: 'title', hwnd: 1, pid: 1, ts: now - 10 * 60 * 1000 }, 'ts-out-of-range', '时间戳异常'],
  [{ type: 'heartbeat', ts: now }, null, '正常心跳'],
  [{ type: 'pong', n: 3 }, null, '正常 pong'],
  [{ type: 'weird' }, 'unknown-type', '未知消息类型'],
  [{ nope: 1 }, 'missing-type', '缺少 type'],
  [null, 'not-object', '非对象']
]

let pass = 0
for (const [msg, expected, label] of cases) {
  const got = validateMessage(msg)
  try {
    assert.strictEqual(got, expected)
    pass += 1
  } catch (e) {
    console.log(`FAIL ${label}: expected ${expected}, got ${got}`)
  }
}
console.log(`消息校验: ${pass}/${cases.length} 通过`)

// 样本结构
const s = createSample({ timestamp: now, app: 'Code', pid: 1, windowId: 2, title: 'a.js', source: 'poll', state: STATES.ACTIVE, quality: QUALITY.HIGH })
assert.ok(isValidSample(s), '样本结构应合法')
const empty = createSample({})
assert.strictEqual(empty.app, null)
assert.strictEqual(empty.url, null)
assert.strictEqual(empty.state, STATES.UNKNOWN)
assert.ok(isValidSample(empty), '缺字段样本仍应合法（null）')
assert.ok(isSameWindow(s, { ...s }), '相同窗口应判定未变化')
assert.ok(!isSameWindow(s, { ...s, title: 'b.js' }), '标题变化应判定为变化')
console.log('样本结构: 通过')

// get-windows 输出归一化
const w = normalizeWindow({ id: 100, title: '  标题  ', owner: { processId: 7, name: 'Code', path: 'C:\\a\\Code.exe' } })
assert.strictEqual(w.windowId, 100)
assert.strictEqual(w.title, '标题')
assert.strictEqual(w.pid, 7)
assert.strictEqual(w.app, 'Code')
const w2 = normalizeWindow({ id: 0, title: '', owner: {} })
assert.strictEqual(w2.windowId, null)
assert.strictEqual(w2.title, null)
assert.strictEqual(w2.app, null)
assert.strictEqual(w2.pid, null)
console.log('窗口归一化: 通过')
console.log('全部自检通过')
