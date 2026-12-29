import { useMemo, useState } from 'react'
import { Clock, AlertTriangle } from 'lucide-react'
import { ChartCard } from '../StatisticsView'
import {
  formatDuration,
  formatClock,
  KIND_COLORS,
  TIMELINE_KIND_LABELS,
  EVIDENCE_LABELS,
  CONFIDENCE_LABELS,
  evidenceBadgeClass,
  isReportEmpty
} from './helpers'

const FILTERS = ['all', 'manual', 'active', 'idle', 'afk', 'unknown', 'unobserved']

// 时间线：按时间顺序展示聚合后的块（来自 09-B），不重新切分、不补全未观测时段。
export default function TimelineTab({ report, loading }) {
  const [filter, setFilter] = useState('all')

  const blocks = report?.timeline || []
  const range = report?.range

  const visible = useMemo(() => {
    if (filter === 'all') return blocks
    return blocks.filter((b) => b.kind === filter)
  }, [blocks, filter])

  // 时段分布条：默认铺满整个统计区间；若记录只占很小一段，则缩放到有记录的时段（并在下方注明）
  const strip = useMemo(() => {
    if (!range || !blocks.length) return { items: [], from: 0, to: 0, zoomed: false, dataFrom: 0, dataTo: 0 }
    const dayFrom = range.from
    const dayTo = Math.max(range.effectiveTo || range.to, dayFrom + 1)
    const dataFrom = Math.min(...blocks.map((b) => b.start))
    const dataTo = Math.max(...blocks.map((b) => b.end))
    let from = dayFrom
    let to = dayTo
    let zoomed = false
    if ((dataTo - dataFrom) / (dayTo - dayFrom) < 0.25) {
      const pad = 2 * 60 * 1000
      from = Math.max(dayFrom, dataFrom - pad)
      to = Math.min(dayTo, dataTo + pad)
      zoomed = true
    }
    const span = Math.max(1, to - from)
    const items = blocks
      .filter((b) => b.end > from && b.start < to)
      .map((b, i) => {
        const left = Math.max(0, ((b.start - from) / span) * 100)
        const width = Math.max(0.2, ((Math.min(b.end, to) - Math.max(b.start, from)) / span) * 100)
        return { key: `${b.start}-${i}`, left, width, kind: b.kind, block: b }
      })
    return { items, from, to, zoomed, dataFrom, dataTo }
  }, [blocks, range])

  if (!report) {
    return (
      <div className="card p-8 text-center text-sm text-text-tertiary">
        {loading ? '正在读取统计…' : '暂无统计结果'}
      </div>
    )
  }

  if (isReportEmpty(report)) {
    return (
      <div className="card p-8 text-center">
        <p className="text-sm font-medium text-text-primary">该时段没有任何记录</p>
        <p className="mt-1 text-xs text-text-tertiary">没有可展示的时间线。</p>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <ChartCard title="时段分布" icon={<Clock size={15} />}>
        <div className="relative h-10 w-full overflow-hidden rounded-lg bg-surface-hover">
          {strip.items.map((s) => (
            <div
              key={s.key}
              className="absolute top-0 h-full"
              style={{
                left: `${s.left}%`,
                width: `${s.width}%`,
                background: KIND_COLORS[s.kind] || KIND_COLORS.unknown,
                opacity: s.kind === 'unobserved' ? 0.6 : 0.9
              }}
              title={`${formatClock(s.block.start)} ~ ${formatClock(s.block.end)} ${s.block.label}（${formatDuration(
                s.block.spanMs
              )}）`}
            />
          ))}
        </div>
        <div className="mt-2 flex justify-between text-[11px] text-text-tertiary">
          <span>{formatClock(strip.from)}</span>
          <span>{formatClock(strip.to)}</span>
        </div>
        {strip.zoomed && (
          <p className="mt-1 text-[11px] text-text-tertiary">
            已缩放到有记录的时段（{formatClock(strip.dataFrom)} ~ {formatClock(strip.dataTo)}）；整个统计区间为{' '}
            {formatClock(range.from)} ~ {formatClock(range.effectiveTo || range.to)}。
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {FILTERS.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={filter === key ? 'btn btn-soft btn-xs' : 'btn btn-ghost btn-xs'}
            >
              {key !== 'all' && (
                <span className="h-2 w-2 rounded-full" style={{ background: KIND_COLORS[key] }} />
              )}
              {key === 'all' ? '全部' : TIMELINE_KIND_LABELS[key]}
            </button>
          ))}
        </div>
      </ChartCard>

      {report.timelineTruncated && (
        <div className="card flex items-center gap-2 border-warn/40 p-3 text-xs text-warn">
          <AlertTriangle size={14} />
          <span>该时段时间段过多，仅显示最早的 {blocks.length} 段。</span>
        </div>
      )}

      <div className="card divide-y divide-border">
        {visible.length === 0 ? (
          <p className="p-8 text-center text-xs text-text-tertiary">该筛选条件下没有时间段</p>
        ) : (
          visible.map((b, i) => (
            <div key={`${b.start}-${i}`} className="flex items-center gap-3 px-4 py-2.5">
              <span className="w-36 shrink-0 font-mono text-xs text-text-secondary">
                {formatClock(b.start)} ~ {formatClock(b.end)}
              </span>
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: KIND_COLORS[b.kind] }} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-text-primary">
                  {b.kind==='manual' && <span className="mr-2 text-primary">手动 · 实际 {formatDuration(b.actualMs ?? b.spanMs)}</span>}{b.label || TIMELINE_KIND_LABELS[b.kind]}
                  {b.projects?.length > 0 && (
                    <span className="ml-2 text-xs text-text-tertiary">{b.projects[0].name}</span>
                  )}
                </p>
                {b.titles?.length > 0 && (
                  <p className="truncate text-[11px] text-text-tertiary">{b.titles[0].name}</p>
                )}
                {b.gapMs > 0 && (
                  <p className="text-[11px] text-text-tertiary">
                    其中含采样缝隙 {formatDuration(b.gapMs)}
                    {b.segments > 1 ? ` · 合并 ${b.segments} 段` : ''}
                  </p>
                )}
              </div>
              <span className={evidenceBadgeClass(b.evidence)}>{EVIDENCE_LABELS[b.evidence] || b.evidence}</span>
              <span className="hidden w-14 text-right text-[11px] text-text-tertiary sm:inline">
                {CONFIDENCE_LABELS[b.confidence] || b.confidence}
              </span>
              <span className="min-w-20 shrink-0 text-right text-sm font-medium text-text-primary">
                {b.kind==='manual'?'本段计入 ':''}{formatDuration(b.end-b.start)}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
