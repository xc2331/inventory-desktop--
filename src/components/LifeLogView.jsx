import { allowDiscard, useEditing } from '../hooks/useUnsavedChanges'
import useCalendarDay from '../hooks/useCalendarDay'
import { useState, useEffect, useCallback, useRef } from 'react'
import SettingsView from './SettingsView'
import {
  LayoutGrid,
  Clock,
  BarChart3,
  Sparkles,
  History,
  Settings,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  AlertTriangle,
  Loader2
} from 'lucide-react'
import PageHeader from './PageHeader'
import { cn } from '../lib/cn'
import { fetchLifeLogStats } from '../lib/api'
import { KIND_LABELS, toDateInput, parseDateInput, periodStart, shiftAnchor, formatDateTime } from './LifeLog/helpers'
import OverviewTab from './LifeLog/OverviewTab'
import TimelineTab from './LifeLog/TimelineTab'
import StatsTab from './LifeLog/StatsTab'
import SummaryTab from './LifeLog/SummaryTab'
import HistoryTab from './LifeLog/HistoryTab'
import SettingsTab from './LifeLog/SettingsTab'

const TABS = [
  { key: 'overview', icon: LayoutGrid, label: '工作概览', color: '#10b981' },
  { key: 'timeline', icon: Clock, label: '时间线', color: '#0ea5e9' },
  { key: 'stats', icon: BarChart3, label: '统计分析', color: '#8b5cf6' },
  { key: 'summary', icon: Sparkles, label: 'AI 工作报告', color: '#f59e0b' },
  { key: 'history', icon: History, label: '历史归档', color: '#14b8a6' },
  { key: 'settings', icon: Settings, label: '设置', color: '#64748b' }
]

const KINDS = ['day', 'week', 'month']

// LifeLog 主页面：周期切换 + 日期选择 + 六个分区。
// 所有统计数字都来自主进程 09-B 聚合器，页面不生成任何演示数据。
export default function LifeLogView({ onBack, showToast }) {
  const currentDay = useCalendarDay()
  const editing = useEditing()
  const heldDay = useRef(currentDay)
  if (!editing) heldDay.current = currentDay
  const today = heldDay.current
  const [kind, setKind] = useState('day')
  // null follows today; a historical selection stays where the user left it.
  const [selected, setSelected] = useState(null)
  const anchor = selected ?? today
  const from = periodStart(kind, anchor)
  const period = kind + ':' + from
  const dateInput = toDateInput(anchor)
  const todayInput = toDateInput(today)
  const [activeTab, setActiveTab] = useState('overview')
  const [archiveId, setArchiveId] = useState(null)
  const [pendingDraftId, setPendingDraftId] = useState(null)
  const [showAI, setShowAI] = useState(false)
  const [result, setResult] = useState(null)
  const [reloadToken, setReloadToken] = useState(0)
  const report = result?.period === period ? result.report : null
  const error = result?.period === period ? result.error : ''
  const loading = result?.period !== period || result.token !== reloadToken || result.today !== today
  const reload = useCallback(() => setReloadToken(n => n + 1), [])

  function selectPeriod(nextKind, date, checked=false) {
    if (!checked && (nextKind !== kind || periodStart(nextKind,date)!==from) && !allowDiscard()) return
    if (date == null || !Number.isFinite(date)) return
    setKind(nextKind)
    setSelected(date >= today ? null : date)
    if (kind !== nextKind || from !== periodStart(nextKind, date)) setPendingDraftId(null)
  }

  function openDraft(id, draft) {
    if (!KINDS.includes(draft?.kind) || !Number.isFinite(draft.range?.from)) {
      showToast?.('无法定位这份草稿的统计周期', 'error')
      return
    }
    selectPeriod(draft.kind, draft.range.from, true)
    setPendingDraftId(id)
    setActiveTab('summary')
  }

  useEffect(() => {
    let cancelled = false
    const finish = (report, error = '') => {
      if (!cancelled) setResult({ period, report, error, token: reloadToken, today })
    }
    fetchLifeLogStats({ kind, anchor: from })
      .then(res => {
        if (res?.ok && res.report) finish(res.report)
        else finish(null, res?.error || '统计读取失败')
      })
      .catch(e => finish(null, e?.message || '统计读取失败'))
    return () => { cancelled = true }
  }, [kind, from, period, reloadToken, today])

  const rangeText = report?.label || ''

  return (
    <>
    {showAI && <SettingsView aiOnly onBack={() => setShowAI(false)} />}
    <div className={cn("h-full min-w-0 flex-1 flex-col bg-bg", showAI ? "hidden" : "flex")}>
      {!showAI && <PageHeader
        title="LifeLog"
        subtitle="本机记录电脑活动，上传由你控制"
        action={
          <>
          <button
            onClick={reload}
            disabled={loading}
            className="btn btn-secondary btn-sm"
            title="重新读取当前时段的统计"
          >
            <RefreshCw size={14} className="shrink-0" />
            刷新
          </button>
          <button type="button" onClick={() => {if (activeTab !== 'summary' && allowDiscard()) setActiveTab('summary')}} className="btn btn-primary btn-sm"><Sparkles size={14} />生成报告</button>
          </>
        }
      />}

      <main className="flex-1 overflow-y-auto p-3 lg:p-5 lifelog-content">
        <div className="mx-auto max-w-[1520px] space-y-5">
          {/* 周期切换 + 日期选择 */}
          <div className="card flex flex-wrap items-center gap-3 p-3">
            <div className="segmented" role="group" aria-label="统计周期">
              {KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  data-active={kind === k}
                  onClick={() => selectPeriod(k, anchor)}
                  className="segmented-item"
                >
                  {KIND_LABELS[k]}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => selectPeriod(kind, shiftAnchor(kind, anchor, -1))}
                className="btn btn-secondary btn-icon btn-sm"
                title={`上一${KIND_LABELS[kind]}`}
                aria-label={`上一${KIND_LABELS[kind]}`}
              >
                <ChevronLeft size={15} />
              </button>
              <input
                type="date"
                value={dateInput}
                max={todayInput}
                onChange={e => selectPeriod(kind, parseDateInput(e.target.value))}
                className="input h-8 w-36 py-0"
                aria-label="选择日期"
              />
              <button
                type="button"
                onClick={() => selectPeriod(kind, shiftAnchor(kind, anchor, 1))}
                disabled={from >= periodStart(kind, today)}
                className="btn btn-secondary btn-icon btn-sm"
                title={`下一${KIND_LABELS[kind]}`}
                aria-label={`下一${KIND_LABELS[kind]}`}
              >
                <ChevronRight size={15} />
              </button>
              <button
                type="button"
                onClick={() => selectPeriod(kind, today)}
                disabled={dateInput >= todayInput}
                className="btn btn-soft btn-sm"
              >
                今天
              </button>
            </div>

            <div className="ml-auto flex min-w-0 items-center gap-2 text-xs text-text-tertiary">
              {rangeText && <span className="truncate text-sm font-medium text-text-primary">{rangeText}</span>}
              {report && !report.range?.partial && (
                <span>
                  {formatDateTime(report.range?.from)} ~ {formatDateTime(report.range?.to)}
                </span>
              )}
              {report?.range?.partial && <span className="badge badge-warn">时段尚未结束</span>}
            </div>
          </div>

          {/* 分区选项卡 */}
          <div className="sticky top-0 z-20 -mx-1 overflow-x-auto px-1 pb-1">
            <div className="flex flex-wrap gap-1 rounded-2xl border border-border bg-surface p-1.5 shadow-card">
              {TABS.map((tab) => {
                const Icon = tab.icon
                const active = activeTab === tab.key
                return (
                  <button
                    key={tab.key}
                    onClick={() => { if (tab.key !== activeTab && allowDiscard()) { setArchiveId(null); setPendingDraftId(null); setActiveTab(tab.key) } }}
                    className={cn(
                      'relative flex shrink-0 items-center gap-1.5 rounded-xl px-2 xl:px-3 py-2 text-sm font-medium transition-smooth',
                      active ? 'text-white' : 'text-text-secondary hover:bg-surface-hover'
                    )}
                  >
                    {active && (
                      <span
                        className="absolute inset-0 rounded-xl"
                        style={{ background: tab.color }}
                      />
                    )}
                    <Icon size={15} className="relative z-10" />
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* 内容区 */}
          {activeTab === 'settings' ? (
            <SettingsTab showToast={showToast} onOpenAISettings={() => setShowAI(true)} />
          ) : activeTab === 'history' ? (
            <HistoryTab initialId={archiveId} showToast={showToast} onOpenDraft={openDraft} />
          ) : error ? (
            <div className="card flex items-center gap-3 border-danger/40 p-5 text-sm text-danger">
              <AlertTriangle size={18} />
              <span>{error}</span>
            </div>
          ) : loading && !report ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-text-tertiary">
              <Loader2 size={16} className="animate-spin" />
              正在读取统计…
            </div>
          ) : (
              <div key={period}>
                {activeTab === 'overview' && <OverviewTab anchor={anchor} report={report} loading={loading} onChange={reload} showToast={showToast} onOpenSummary={(id, archived) => { if(archived){setArchiveId(archived);setActiveTab('history');return} setPendingDraftId(id || null); setActiveTab('summary') }} />}
                {activeTab === 'timeline' && <TimelineTab report={report} loading={loading} />}
                {activeTab === 'stats' && <StatsTab report={report} kind={kind} loading={loading} />}
                {activeTab === 'summary' && (
                  <SummaryTab report={report} kind={kind} anchor={anchor} showToast={showToast} initialDraftId={pendingDraftId} onOpenDraft={openDraft} />
                )}
              </div>
          )}
        </div>
      </main>
    </div>
    </>
  )
}
