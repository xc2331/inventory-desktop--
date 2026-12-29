'use strict'

// LifeLogStateStore 测试：真实 better-sqlite3（临时库文件），不依赖 Electron 运行时。
// 运行：node lifelog/tests/lifelog-state-store.test.js
//
// 覆盖：初始状态落库 / 只在变化时写入 / unknown 独立 / 时间单调与区间不重叠 /
//       写库失败与恢复重试 / 重启继承 / 无库与关库不抛错 / audit 统计

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Database = require('better-sqlite3')
const { LifeLogStateStore, TABLE } = require('../../electron/lifelog-state-store')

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

const quiet = { info() {}, warn() {}, error() {}, debug() {} }
const T0 = 1700000000000
const tmpFiles = []

function openDb() {
  const p = path.join(os.tmpdir(), `lifelog-state-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
  tmpFiles.push(p)
  const db = new Database(p)
  db.pragma('journal_mode = WAL')
  return db
}

function makeStore(getDb, extra = {}) {
  // 测试用固定会话起点，避免真实时钟把历史时间戳钳到"现在"
  return new LifeLogStateStore({ getDb, logger: quiet, startTs: T0, ...extra })
}

function ev(ts, state, extra = {}) {
  return {
    ts,
    state,
    stateSince: extra.stateSince === undefined ? ts : extra.stateSince,
    awaySince: extra.awaySince === undefined ? null : extra.awaySince,
    idleSeconds: extra.idleSeconds === undefined ? 0 : extra.idleSeconds,
    source: extra.source || 'power-monitor:test',
    previousState: extra.previousState === undefined ? null : extra.previousState,
    initial: extra.initial === true
  }
}

async function main() {
  await test('启动初始状态必须落库，同状态重复调用不重复写入', async () => {
    const db = openDb()
    const store = makeStore(() => db)
    const r1 = store.save(ev(T0, 'active', { initial: true, idleSeconds: 3 }))
    assert.equal(r1.inserted, true)
    assert.ok(r1.id > 0)
    const r2 = store.save(ev(T0 + 2000, 'active'))
    assert.equal(r2.inserted, false)
    assert.equal(r2.reason, 'duplicate')
    const rows = store.recent(10)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].state, 'active')
    assert.equal(rows[0].idle_seconds, 3)
    assert.equal(rows[0].source, 'power-monitor:test')
    db.close()
  })

  await test('unknown 独立写入，previous_state 串联正确', async () => {
    const db = openDb()
    const store = makeStore(() => db)
    store.save(ev(T0, 'active', { initial: true }))
    store.save(ev(T0 + 4000, 'unknown', { previousState: 'active', idleSeconds: null }))
    store.save(ev(T0 + 9000, 'active', { previousState: 'unknown' }))
    const rows = store.recent(10)
    assert.deepEqual(rows.map((r) => r.state), ['active', 'unknown', 'active'])
    assert.equal(rows[1].previous_state, 'active')
    assert.equal(rows[2].previous_state, 'unknown')
    assert.equal(rows[1].idle_seconds, null)
    db.close()
  })

  await test('时间回拨不产生负时长：ts 与 state_since 单调不减', async () => {
    const db = openDb()
    const store = makeStore(() => db)
    store.save(ev(T0, 'active', { initial: true, stateSince: T0 - 5000 }))
    store.save(ev(T0 + 10000, 'idle', { stateSince: T0 + 10000 }))
    // 人为回拨：状态起点与检测时刻都早于已落库的行
    store.save(ev(T0 - 60000, 'locked', { stateSince: T0 - 90000 }))
    const rows = store.recent(10)
    assert.equal(rows.length, 3)
    const last = rows[rows.length - 1]
    assert.ok(last.ts >= rows[rows.length - 2].ts, 'ts 不得倒退')
    assert.ok(last.state_since >= rows[rows.length - 2].state_since, 'state_since 不得倒退')
    assert.ok(last.state_since <= last.ts, 'state_since 不得晚于 ts')
    const audit = store.audit(50)
    assert.equal(audit.ok, true)
    assert.equal(audit.overlaps.length, 0)
    assert.equal(audit.negatives.length, 0)
    db.close()
  })

  await test('idle 回溯起点早于上一条 ts、晚于上一条 state_since：原样保存，AFK 延迟不计入 active', async () => {
    const db = openDb()
    const store = makeStore(() => db)
    // 会话内回溯：active 在 T0+10000 才被检测到，真实起点是最后一次输入 T0+5000
    store.save(ev(T0, 'unknown', { initial: true }))
    store.save(ev(T0 + 10000, 'active', { stateSince: T0 + 5000 }))
    // idle 在 T0+40000 被检测到，起点回溯到最后一次输入 T0+5000
    // 该起点早于上一条 ts(T0+10000)，但等于上一条 state_since(T0+5000)
    store.save(ev(T0 + 40000, 'idle', { stateSince: T0 + 5000, previousState: 'active', idleSeconds: 35 }))
    const rows = store.recent(10)
    assert.equal(rows.length, 3)
    const [unknownRow, activeRow, idleRow] = rows

    assert.equal(idleRow.state_since, T0 + 5000, 'idle 起点必须保留回溯值')
    assert.ok(idleRow.state_since < activeRow.ts, '前置条件：回溯起点确实早于上一条 ts')
    assert.ok(idleRow.state_since >= activeRow.state_since, '仍不得早于上一条 state_since')

    // ts 与 state_since 各自单调不减
    assert.ok(activeRow.ts >= unknownRow.ts, 'ts 必须单调不减')
    assert.ok(idleRow.state_since >= activeRow.state_since, 'state_since 必须单调不减')

    // 数据自洽：idleSeconds 与 ts - state_since 一致（允许 1s 取整误差）
    const awayMs = idleRow.ts - idleRow.state_since
    assert.equal(awayMs, 35000)
    assert.ok(Math.abs(idleRow.idle_seconds * 1000 - awayMs) <= 1000, 'idleSeconds 应与 ts-state_since 一致')

    // AFK 延迟不进入 active：最后一次输入之后的时间全部归入 idle
    const a = store.audit(10, idleRow.ts)
    assert.equal(a.durations.unknown, 5000)
    assert.equal(a.durations.active || 0, 0)
    assert.equal(a.durations.idle, 35000)
    assert.equal(a.overlaps.length, 0)
    assert.equal(a.negatives.length, 0)
    db.close()
  })

  await test('audit(cutoff)：最后一条状态可统计到指定截止时间', async () => {
    const db = openDb()
    const store = makeStore(() => db)
    store.save(ev(T0, 'active', { initial: true }))
    store.save(ev(T0 + 10000, 'idle', { stateSince: T0 + 10000, idleSeconds: 180, previousState: 'active' }))
    // 运行中查询：idle 一直持续到截止时刻 T0+25000
    const a = store.audit(10, T0 + 25000)
    assert.equal(a.durations.active, 10000)
    assert.equal(a.durations.idle, 15000, '最后一条状态必须能算到 cutoff，不能恒为 0')
    assert.equal(a.lastState, 'idle')
    assert.equal(a.lastStateSince, T0 + 10000)
    assert.equal(a.cutoff, T0 + 25000)
    assert.equal(a.unknownMs, 0)
    // 截止时间早于最后一条起点：时长为 0，且绝不能出现负时长
    const b = store.audit(10, T0 + 5000)
    assert.equal(b.durations.idle || 0, 0)
    assert.equal(b.negatives.length, 0)
    db.close()
  })

  await test('正常退出：登记真实停止时间，退出后的时间不再累计', async () => {
    const db = openDb()
    const file = db.name
    const s1 = makeStore(() => db)
    s1.save(ev(T0, 'active', { initial: true }))
    s1.save(ev(T0 + 10000, 'idle', { stateSince: T0 + 10000, previousState: 'active' }))
    const c = s1.close('app-quit', T0 + 15000)
    assert.equal(c.ok, true)
    db.close()
    // 退出很久之后再生成日报：截止时间远超退出时间
    const db2 = new Database(file)
    const s2 = makeStore(() => db2)
    const a = s2.audit(10, T0 + 3600000)
    assert.equal(a.tailSource, 'clean-exit')
    assert.equal(a.durations.active, 10000)
    assert.equal(a.durations.idle, 5000, 'idle 只统计到退出时间 T0+15000')
    // 新会话的行不受上一次退出边界影响，可以继续统计到 cutoff
    s2.save(ev(T0 + 3600000, 'active', { initial: true }))
    const b = s2.audit(10, T0 + 3600100)
    assert.equal(b.durations.active, 10100, '新会话继续按 cutoff 累计')
    db2.close()
  })

  await test('异常退出：无法确认的时间不计入 active 或 idle', async () => {
    const db = openDb()
    const file = db.name
    const s1 = makeStore(() => db)
    s1.save(ev(T0, 'active', { initial: true }))
    s1.save(ev(T0 + 10000, 'idle', { stateSince: T0 + 10000, previousState: 'active' }))
    // 不调用 close，直接断开连接，等价于崩溃/断电
    db.close()
    const db2 = new Database(file)
    const s2 = makeStore(() => db2)
    const a = s2.audit(10, T0 + 3600000)
    assert.equal(a.tailSource, 'unclean-exit')
    assert.equal(a.durations.active, 10000, '异常退出只算到最后一次检测时间')
    assert.equal(a.durations.idle || 0, 0, '最后一次检测之后的时间不得继续累计')
    assert.equal(a.unknownMs, 0)
    assert.equal(a.negatives.length, 0)
    db2.close()
  })

  await test('close 之后同一实例 audit 不再累计到退出时间之后', async () => {
    const db = openDb()
    const s = makeStore(() => db)
    s.save(ev(T0, 'active', { initial: true }))
    s.save(ev(T0 + 8000, 'idle', { stateSince: T0 + 8000, previousState: 'active' }))
    const lastId = s.recent(1)[0].id
    const c = s.close('app-quit', T0 + 12000)
    assert.equal(c.ok, true)
    assert.equal(s.audit(10, T0 + 1).tailCapRowId, lastId, '_tailCapRowId 必须指向当前会话最后一条已持久化记录')
    // 退出后很久才生成日报：idle 只能算到退出时间 T0+12000
    const a = s.audit(10, T0 + 600000)
    assert.equal(a.tailSource, 'clean-exit')
    assert.equal(a.tailCapRowId, lastId)
    assert.equal(a.durations.active, 8000)
    assert.equal(a.durations.idle, 4000, 'close 之后同一实例也不得累计到退出时间之后')
    assert.equal(a.negatives.length, 0)
    db.close()
  })

  await test('跨会话：重启后的 idle 回溯不得早于本次启动时间', async () => {
    const db = openDb()
    const file = db.name
    const s1 = makeStore(() => db)
    s1.save(ev(T0, 'active', { initial: true }))
    s1.close('app-quit', T0 + 5000)
    db.close()

    // 5 小时后重启：首次采样就处于 idle，IdleProvider 会回溯到最后一次输入（软件未运行时）
    const start = T0 + 5 * 3600 * 1000
    const db2 = new Database(file)
    const s2 = makeStore(() => db2, { startTs: start })
    s2.save(ev(start + 1000, 'idle', { initial: true, stateSince: start - 200000, idleSeconds: 201 }))
    const row = s2.recent(5).pop()
    assert.equal(row.state_since, start, '跨会话回溯必须截到本次启动时间，否则会把未运行时间算作空闲')
    assert.ok(row.state_since >= start)

    const a = s2.audit(5, start + 60000)
    assert.equal(a.durations.idle, 60000, '只统计本次运行期间的空闲')
    assert.equal(a.durations.active, 5000, '上一次会话的 active 不受影响')
    assert.equal(a.overlaps.length, 0)
    assert.equal(a.negatives.length, 0)
    db2.close()
  })

  await test('写库失败不抛出、计入失败数，恢复后补写且不伪造', async () => {
    const real = openDb()
    const broken = {
      exec() {
        throw new Error('database is locked')
      },
      prepare() {
        throw new Error('database is locked')
      }
    }
    let target = broken
    const store = makeStore(() => target)
    const r1 = store.save(ev(T0, 'active', { initial: true }))
    assert.equal(r1.inserted, false)
    assert.equal(r1.reason, 'db-error')
    assert.equal(store.stats().errors, 1)
    assert.equal(store.stats().pending, 1)
    assert.equal(store.lastPersisted(), null, '失败时不得留下已持久化记录')
    assert.equal(store.recent(10).length, 0)

    target = real
    const flushed = store.flush()
    assert.equal(flushed.inserted, true)
    assert.equal(flushed.pending, 0)
    assert.equal(store.recent(10).length, 1)
    assert.equal(store.recent(10)[0].state, 'active')
    assert.equal(store.stats().errors, 1)
    real.close()
  })

  await test('重启后继承库中最后状态：初始行不倒退，previous_state 用真实上一条', async () => {
    const db = openDb()
    const store = makeStore(() => db)
    store.save(ev(T0, 'active', { initial: true }))
    store.save(ev(T0 + 10000, 'idle'))
    const store2 = makeStore(() => db)
    // 重启后系统已恢复活动：初始行强制写入，即使状态与上一条相同
    const r = store2.save(ev(T0 + 2000, 'idle', { initial: true }))
    assert.equal(r.inserted, true)
    const rows = store2.recent(10)
    assert.equal(rows.length, 3)
    const last = rows[rows.length - 1]
    assert.equal(last.state, 'idle')
    assert.ok(last.ts >= rows[rows.length - 2].ts)
    assert.equal(last.previous_state, 'idle')
    const audit = store2.audit(50)
    assert.equal(audit.ok, true)
    db.close()
  })

  await test('audit：unknown 时长独立统计，不并入 active/idle', async () => {
    const db = openDb()
    const store = makeStore(() => db)
    store.save(ev(T0, 'active', { initialState: T0, stateSince: T0 }))
    store.save(ev(T0 + 10000, 'idle', { stateSince: T0 + 10000 }))
    store.save(ev(T0 + 30000, 'unknown', { stateSince: T0 + 30000 }))
    store.save(ev(T0 + 50000, 'active', { stateSince: T0 + 50000 }))
    const audit = store.audit(50)
    assert.equal(audit.rows, 4)
    assert.equal(audit.unknownMs, 20000)
    assert.deepEqual(audit.byState, { active: 2, idle: 1, unknown: 1 })
    assert.equal(audit.ok, true)
    db.close()
  })

  await test('无库或 getDb 抛错时 save 不抛，返回 no-db', async () => {
    const noDb = makeStore(() => null)
    assert.equal(noDb.save(ev(T0, 'active')).reason, 'no-db')
    const thrower = makeStore(() => {
      throw new Error('db handle lost')
    })
    const r = thrower.save(ev(T0, 'active'))
    assert.equal(r.inserted, false)
    assert.equal(r.reason, 'no-db')
    assert.deepEqual(thrower.recent(5), [])
  })

  await test('数据库关闭后写入失败但不抛错，表结构与索引正确', async () => {
    const db = openDb()
    const store = makeStore(() => db)
    store.save(ev(T0, 'active', { initial: true }))
    const cols = db.prepare(`PRAGMA table_info(${TABLE})`).all().map((c) => c.name)
    assert.deepEqual(cols, [
      'id',
      'ts',
      'state',
      'state_since',
      'away_since',
      'idle_seconds',
      'source',
      'previous_state',
      'created_at'
    ])
    const idx = db.prepare(`PRAGMA index_list(${TABLE})`).all().map((i) => i.name)
    assert.ok(idx.includes('idx_lifelog_state_ts'))
    assert.ok(idx.includes('idx_lifelog_state_state'))
    db.close()
    const r = store.save(ev(T0 + 1000, 'idle'))
    assert.equal(r.inserted, false)
    assert.equal(r.reason, 'db-error')
  })

  await test('非法状态被拒绝，pending 上限不会无限增长', async () => {
    const db = openDb()
    const store = makeStore(() => db)
    assert.equal(store.save({ ts: T0, state: 'nonsense' }).reason, 'invalid-state')
    const broken = { exec() { throw new Error('disk I/O error') }, prepare() { throw new Error('disk I/O error') } }
    const bad = makeStore(() => broken)
    const states = ['active', 'idle', 'locked', 'sleep', 'paused', 'unknown']
    for (let i = 0; i < 40; i += 1) {
      bad.save(ev(T0 + i * 1000, states[i % states.length]))
    }
    assert.ok(bad.stats().pending <= 20, `pending=${bad.stats().pending} 应不超过 20`)
    assert.ok(bad.stats().errors >= 40)
    db.close()
  })

  // 清理临时库
  for (const f of tmpFiles) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(f + suffix)
      } catch (_) {
        /* ignore */
      }
    }
  }

  const passed = results.filter((r) => r.ok).length
  console.log(`\nLifeLogStateStore 测试：${passed}/${results.length} 通过`)
  if (passed !== results.length) process.exitCode = 1
}

main().catch((e) => {
  console.error('测试运行异常:', e)
  process.exitCode = 1
})
