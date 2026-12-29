// LifeLog 页面共用工具：时长/时间格式化、周期换算、文案与配色
// 统计口径与 09-B 聚合器保持一致，这里只做展示层换算，不重新计算任何统计值。

function pad2(n) {
  return String(n).padStart(2, '0')
}

/** 中文时长：1小时12分 / 12分30秒 / 45秒（与聚合器 formatDuration 同口径） */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return m > 0 ? `${h}小时${m}分` : `${h}小时`
  if (m > 0) return s > 0 ? `${m}分${s}秒` : `${m}分`
  return `${s}秒`
}

export function formatClock(ts) {
  const d = new Date(ts)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export function formatDate(ts) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function formatDateTime(ts) {
  return `${formatDate(ts)} ${formatClock(ts)}`
}

export function formatPercent(part, all, digits = 1) {
  if (!all) return '0%'
  return `${((part / all) * 100).toFixed(digits)}%`
}

/** 时间戳 → <input type="date"> 用的 yyyy-mm-dd（本地时区） */
export function toDateInput(ts) {
  return formatDate(ts)
}

/** yyyy-mm-dd → 本地零点时间戳；非法返回 null */
export function parseDateInput(value) {
  if (!value || typeof value !== 'string') return null
  const [y, m, d] = value.split('-').map(Number)
  if (!y || !m || !d) return null
  const date = new Date(y, m - 1, d)
  return toDateInput(date) === value ? date.getTime() : null
}

/** Mirror the aggregator's local calendar boundaries, including Monday-based weeks. */
export function periodStart(kind, ts) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  if (kind === 'week') d.setDate(d.getDate() - (d.getDay() + 6) % 7)
  if (kind === 'month') d.setDate(1)
  return d.getTime()
}

/** 按周期把锚点前后移动 dir 个周期（-1 上一周期，1 下一周期） */
export function shiftAnchor(kind, ts, dir) {
  const d = new Date(ts)
  if (kind === 'week') return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7 * dir).getTime()
  if (kind === 'month') return new Date(d.getFullYear(), d.getMonth() + dir, 1).getTime()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + dir).getTime()
}

export const KIND_LABELS = { day: '日', week: '周', month: '月' }

export const STATE_LABELS = {
  active: '活动',
  idle: '空闲',
  locked: '锁屏',
  sleep: '休眠',
  paused: '暂停',
  unknown: '未知状态'
}

export const EVIDENCE_LABELS = {
  observed: '真实观测',
  inferred: '规则推测',
  unknown: '未知'
}

export const CONFIDENCE_LABELS = {
  high: '高',
  medium: '中',
  low: '低',
  unknown: '未知',
  none: '无'
}

export const TIMELINE_KIND_LABELS = {
  manual: '手动活动',
  active: '活动',
  idle: '空闲',
  afk: '离开',
  unknown: '未知状态',
  unobserved: '未观测'
}

/** 时间线/占比条配色：与现有统计页色板一致 */
export const KIND_COLORS = {
  manual: '#0ea5e9',
  active: '#10b981',
  idle: '#f59e0b',
  afk: '#94a3b8',
  unknown: '#a855f7',
  unobserved: '#d6d3d1'
}

export const CHART_COLORS = [
  '#10b981',
  '#14b8a6',
  '#0ea5e9',
  '#8b5cf6',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#6366f1',
  '#84cc16',
  '#06b6d4',
  '#f97316',
  '#a855f7'
]

/** 报告是否完全没有任何记录（用于区分「无数据」与「读取失败」） */
export function isReportEmpty(report) {
  if (!report || !report.totals) return true
  const t = report.totals
  return !t.sessionMs && !t.manualActiveMs && !report.files?.total && !report.sites?.visits
}

/** 证据徽章样式 */
export function evidenceBadgeClass(evidence) {
  if (evidence === 'observed') return 'badge badge-ok'
  if (evidence === 'inferred') return 'badge badge-warn'
  return 'badge'
}
