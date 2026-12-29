'use strict'

// LifeLog 统一活动样本结构。所有采集通道（事件 / 轮询 / 后续浏览器、应用识别）
// 都必须归一化成这个结构，由上层单一入口消费，禁止各采集模块自行落库。

/** 活动状态（本轮只用 active/unknown，其余为后续任务预留） */
const STATES = Object.freeze({
  ACTIVE: 'active',
  IDLE: 'idle',
  LOCKED: 'locked',
  SLEEP: 'sleep',
  PAUSED: 'paused',
  UNKNOWN: 'unknown'
})

/** 数据质量：high=关键字段齐全且来源可靠，medium=缺标题等次要字段，low=仅能确认部分字段 */
const QUALITY = Object.freeze({
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
  UNKNOWN: 'unknown'
})

const SAMPLE_FIELDS = Object.freeze([
  'timestamp',
  'app',
  'pid',
  'windowId',
  'title',
  'url',
  'filePath',
  'projectPath',
  'idleSeconds',
  'state',
  'source',
  'quality'
])

function strOrNull(v) {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t.length ? t : null
}

function numOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * 归一化一个活动样本：无法获得的字段一律为 null，不做猜测填充。
 * @param {object} input 部分字段
 * @returns {{timestamp:number,app:string|null,pid:number|null,windowId:number|null,title:string|null,url:string|null,filePath:string|null,projectPath:string|null,idleSeconds:number|null,state:string,source:string|null,quality:string}}
 */
function createSample(input = {}) {
  const state = Object.values(STATES).includes(input.state) ? input.state : STATES.UNKNOWN
  const quality = Object.values(QUALITY).includes(input.quality) ? input.quality : QUALITY.UNKNOWN
  return {
    timestamp: numOrNull(input.timestamp) ?? Date.now(),
    app: strOrNull(input.app),
    pid: numOrNull(input.pid),
    windowId: numOrNull(input.windowId),
    title: strOrNull(input.title),
    url: strOrNull(input.url),
    filePath: strOrNull(input.filePath),
    projectPath: strOrNull(input.projectPath),
    idleSeconds: numOrNull(input.idleSeconds),
    state,
    source: strOrNull(input.source),
    quality
  }
}

/** 两个样本是否指向同一个前台窗口（同一窗口同一标题视为无变化） */
function isSameWindow(a, b) {
  if (!a || !b) return false
  return a.windowId === b.windowId && a.app === b.app && a.pid === b.pid && a.title === b.title
}

/** 结构化校验：字段齐备、类型正确 */
function isValidSample(s) {
  if (!s || typeof s !== 'object') return false
  if (typeof s.timestamp !== 'number' || !Number.isFinite(s.timestamp)) return false
  for (const k of ['app', 'title', 'url', 'filePath', 'projectPath', 'source']) {
    if (!(k in s)) return false
    if (s[k] !== null && typeof s[k] !== 'string') return false
  }
  for (const k of ['pid', 'windowId', 'idleSeconds']) {
    if (!(k in s)) return false
    if (s[k] !== null && typeof s[k] !== 'number') return false
  }
  if (!Object.values(STATES).includes(s.state)) return false
  if (!Object.values(QUALITY).includes(s.quality)) return false
  return true
}

/** 转成便于写日志/JSONL 的一行 */
function toLogLine(s, extra = {}) {
  return JSON.stringify({ ...extra, ...s })
}

module.exports = { STATES, QUALITY, SAMPLE_FIELDS, createSample, isSameWindow, isValidSample, toLogLine }
