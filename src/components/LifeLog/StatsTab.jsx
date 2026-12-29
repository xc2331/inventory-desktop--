import { useMemo } from 'react'
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as ReTooltip
} from 'recharts'
import { AppWindow, FolderGit2, Layers, CalendarDays, FileText, Globe, ShieldCheck } from 'lucide-react'
import { ChartCard } from '../StatisticsView'
import {
  formatDuration,
  CHART_COLORS,
  KIND_COLORS,
  TIMELINE_KIND_LABELS,
  EVIDENCE_LABELS,
  CONFIDENCE_LABELS,
  evidenceBadgeClass,
  isReportEmpty
} from './helpers'

import { projectShares } from './reportMath'
const TOP_N = 10

function durationTick(ms) {
  return `${Math.round((ms || 0) / 60000)}分`
}

function durationTooltip(value, name) {
  return [formatDuration(value), name]
}

function Empty({ text = '该时段没有数据' }) {
  return <p className="py-8 text-center text-xs text-text-tertiary">{text}</p>
}

// 统计分析：图表数据全部来自 09-B 聚合结果，页面只做排序/截断展示。
export default function StatsTab({ report, kind, loading }) {
  const apps = useMemo(() => (report?.apps || []).slice(0, TOP_N), [report])
  const categories = useMemo(() => (report?.categories || []).slice(0, TOP_N), [report])
  const topProjects = report?.projects || []
  const byDay = report?.byDay || []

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
        <p className="mt-1 text-xs text-text-tertiary">没有可分析的数据。</p>
      </div>
    )
  }

  const totals = report.totals
  const totalMs = totals.combinedActiveMs ?? totals.activeMs
  const shares = projectShares(report.projects || [], totalMs)
  const files = report.files || {}
  const sites = report.sites || {}
  const checks = report.checks || {}

  return (
    <div className="space-y-5">
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title={`电脑应用时长（前 ${TOP_N}）`} icon={<AppWindow size={15} />}>
          {apps.length ? (
            <ResponsiveContainer width="100%" height={Math.max(220, apps.length * 30)}>
              <BarChart data={apps} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" horizontal={false} />
                <XAxis type="number" tickFormatter={durationTick} tick={{ fontSize: 11 }} />
                <YAxis type="category" dataKey="app" width={110} tick={{ fontSize: 11 }} />
                <ReTooltip formatter={durationTooltip} />
                <Bar maxBarSize={36} dataKey="activeMs" name="有效活动" fill={CHART_COLORS[0]} radius={[0, 6, 6, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <Empty text="该时段没有窗口活动记录" />
          )}
        </ChartCard>

        <ChartCard title="项目投入" icon={<FolderGit2 size={15} />}>
          <p className="mb-4 text-xs text-text-secondary">占有效活动 {formatDuration(totalMs)} 的比例，含手动活动。{shares.overlap?'项目可重复归属，比例不可相加。':'每段时间只计一次。'}</p>
          <div className="max-h-64 space-y-4 overflow-y-auto">
            {topProjects.map((p,i)=><div key={p.project}>
              <div className="mb-1 flex gap-3 text-sm"><span className="flex-1 truncate">{p.project}</span>{formatDuration(p.activeMs)}<strong className="w-16 text-right">{shares.values[i]}%</strong></div>
              <div className="h-2 rounded-full bg-surface-hover"><div className="h-full rounded-full" style={{width:shares.values[i]+'%',background:CHART_COLORS[i%CHART_COLORS.length]}}/></div>
            </div>)}
            {!topProjects.length&&<Empty text="暂无项目记录"/>}
          </div>
        </ChartCard>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="电脑活动类别" icon={<Layers size={15} />}>
          {categories.length ? (
            <ResponsiveContainer width="100%" height={210}>
              <BarChart data={categories} margin={{ top: 8, right: 16, left: 8, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
                <XAxis dataKey="category" tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={durationTick} tick={{ fontSize: 11 }} />
                <ReTooltip formatter={durationTooltip} />
                <Bar maxBarSize={36} dataKey="activeMs" name="有效活动" fill={CHART_COLORS[3]} radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <Empty text="该时段没有可识别的类别" />
          )}
        </ChartCard>

        <ChartCard title="每次运行" icon={<CalendarDays size={15} />}>
          {report.sessions?.length ? (
            <div className="max-h-[260px] overflow-y-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border text-text-tertiary">
                    <th className="py-1.5 text-left font-medium">启动</th>
                    <th className="py-1.5 text-left font-medium">结束</th>
                    <th className="py-1.5 text-right font-medium">运行时长</th>
                    <th className="py-1.5 text-right font-medium">有效活动</th>
                    <th className="py-1.5 text-right font-medium">未观测</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {report.sessions.map((s) => (
                    <tr key={`${s.sessionId}-${s.start}`}>
                      <td className="py-1.5 font-mono text-text-secondary">
                        {new Date(s.startedAt).toLocaleString('zh-CN', { hour12: false })}
                      </td>
                      <td className="py-1.5 font-mono text-text-secondary">
                        {new Date(s.endedAt).toLocaleString('zh-CN', { hour12: false })}
                      </td>
                      <td className="py-1.5 text-right text-text-primary">{formatDuration(s.durationMs)}</td>
                      <td className="py-1.5 text-right text-text-primary">{formatDuration(s.activeMs)}</td>
                      <td className="py-1.5 text-right text-text-tertiary">{formatDuration(s.unobservedMs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty text="该时段没有运行记录" />
          )}
        </ChartCard>
      </div>

      {/* 周/月：按自然日拆分 */}
      {kind !== 'day' && (
        <ChartCard title="每日有效活动与电脑状态（独立统计）" icon={<CalendarDays size={15} />}>
          {byDay.length ? (
            <>
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={byDay} margin={{ top: 8, right: 16, left: 8, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tickFormatter={durationTick} tick={{ fontSize: 11 }} />
                  <ReTooltip formatter={durationTooltip} />
                  <Bar maxBarSize={36} dataKey="activeMs" name={TIMELINE_KIND_LABELS.active} fill={KIND_COLORS.active} />
                  {['idle','afk','unobserved'].map(k=><Bar key={k} maxBarSize={28} dataKey={k+'Ms'} name={TIMELINE_KIND_LABELS[k]} fill={KIND_COLORS[k]}/>)}

                </BarChart>
              </ResponsiveContainer>
              <div className="mt-2 flex flex-wrap gap-4 text-xs text-text-secondary">
                {['active', 'idle', 'afk', 'unobserved'].map((k) => (
                  <span key={k} className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: KIND_COLORS[k] }} />
                    {TIMELINE_KIND_LABELS[k]}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <Empty text="该时段没有可拆分的日期" />
          )}
        </ChartCard>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="文件变化" icon={<FileText size={15} />}>
          {files.total ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-bg px-2 py-2">
                  <p className="text-[11px] text-text-tertiary">变化文件</p>
                  <p className="text-base font-semibold text-text-primary">{files.total}</p>
                </div>
                <div className="rounded-lg bg-bg px-2 py-2">
                  <p className="text-[11px] text-text-tertiary">变化事件</p>
                  <p className="text-base font-semibold text-text-primary">{files.events}</p>
                </div>
                <div className="rounded-lg bg-bg px-2 py-2">
                  <p className="text-[11px] text-text-tertiary">归属项目</p>
                  <p className="text-base font-semibold text-text-primary">{files.linked || 0}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="badge badge-ok">本人操作 {files.byVerdict?.user || 0}</span>
                <span className="badge">后台变化 {files.byVerdict?.background || 0}</span>
                <span className="badge badge-warn">无法判断 {files.byVerdict?.unknown || 0}</span>
                <span className={evidenceBadgeClass(files.attributionEvidence)}>
                  归属为{EVIDENCE_LABELS[files.attributionEvidence] || '未知'}
                </span>
              </div>
              {files.byProject?.length > 0 && (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-text-tertiary">
                      <th className="py-1.5 text-left font-medium">项目</th>
                      <th className="py-1.5 text-right font-medium">文件</th>
                      <th className="py-1.5 text-right font-medium">事件</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {files.byProject.slice(0, 8).map((p) => (
                      <tr key={p.project || '(未归属)'}>
                        <td className="max-w-[200px] truncate py-1.5 text-text-secondary">{p.project || '(未归属)'}</td>
                        <td className="py-1.5 text-right text-text-primary">{p.total}</td>
                        <td className="py-1.5 text-right text-text-primary">{p.events}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ) : (
            <Empty text="该时段没有文件变化记录（未配置监听目录时不会有记录）" />
          )}
        </ChartCard>

        <ChartCard title="网站访问（停留为规则推测）" icon={<Globe size={15} />}>
          {sites.visits ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="badge badge-primary">访问 {sites.visits} 次</span>
                <span className="badge">已关联窗口 {sites.linked || 0} 次</span>
                <span className="badge badge-warn">
                  已排除 隐私 {sites.excluded?.private || 0} · 敏感 {sites.excluded?.sensitive || 0} · 其他{' '}
                  {sites.excluded?.other || 0}
                </span>
              </div>
              <div className="max-h-[220px] overflow-y-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-text-tertiary">
                      <th className="py-1.5 text-left font-medium">域名</th>
                      <th className="py-1.5 text-right font-medium">访问</th>
                      <th className="py-1.5 text-right font-medium">估算停留</th>
                      <th className="py-1.5 text-right font-medium">置信度</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {sites.rows.slice(0, 20).map((r) => (
                      <tr key={r.domain}>
                        <td className="max-w-[180px] truncate py-1.5 text-text-secondary" title={r.domain}>
                          {r.domain}
                        </td>
                        <td className="py-1.5 text-right text-text-primary">{r.visits}</td>
                        <td className="py-1.5 text-right text-text-primary">{formatDuration(r.activeMs)}</td>
                        <td className="py-1.5 text-right text-text-tertiary">
                          {CONFIDENCE_LABELS[r.confidence] || r.confidence}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <Empty text="该时段没有网址访问记录（未启用浏览器采集时不会有记录）" />
          )}
        </ChartCard>
      </div>

      <ChartCard title="统计自检" icon={<ShieldCheck size={15} />}>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {[
            ['时长恒等式', checks.identityOk, `差额 ${checks.identityResidualMs || 0}ms`],
            ['应用求和一致', checks.appSumMatchesActive, '应用时长之和 = 电脑活动'],
            shares.overlap ? ['项目多重归属',true,'独立统计，不可相加'] : ['项目求和一致', checks.projectSumMatchesActive, '项目时长之和 = 有效活动'],
            ['无重复计时', checks.doubleCountFree, '各状态时长不重叠'],
            ['时间线有序', checks.timelineSorted, '按时间先后且不重叠'],
            ['重叠区间', (checks.overlapPairs || 0) === 0, `${checks.overlapPairs || 0} 对`]
          ].map(([name, ok, hint]) => (
            <div key={name} className="flex items-center gap-2 rounded-lg bg-bg px-3 py-2">
              <span className={ok ? 'badge badge-ok' : 'badge badge-warn'}>{ok ? '通过' : '注意'}</span>
              <div className="min-w-0">
                <p className="truncate text-xs text-text-primary">{name}</p>
                <p className="truncate text-[11px] text-text-tertiary">{hint}</p>
              </div>
            </div>
          ))}
        </div>
      </ChartCard>
    </div>
  )
}
