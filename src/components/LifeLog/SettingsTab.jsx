import { useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Settings, Pause, Play, FolderPlus, Trash2, RefreshCw, AlertTriangle, FolderOpen, Shield, Loader2 } from 'lucide-react'
import { ChartCard } from '../StatisticsView'
import {
  fetchLifeLogCollectorStatus,
  pauseLifeLogCollector,
  resumeLifeLogCollector,
  setLifeLogWatchRoots,
  setLifeLogBrowserEnabled,
  getLifeLogAutostart,
  setLifeLogAutostart,
  pickFolder
} from '../../lib/api'
import { STATE_LABELS } from './helpers'
import VisionSettings from './VisionSettings'
import AutoReportSettings from './AutoReportSettings'

const GATE_REASONS = {
  manual: '手动暂停',
  locked: '系统锁屏',
  sleep: '系统休眠',
  paused: '采集已暂停'
}

const CHANNEL_NAMES = { window: '窗口', browser: '浏览器', files: '文件', git: 'Git' }
const CHANNEL_STATUS = {
  disabled: ['未开启', 'badge'], running: ['正常运行', 'badge badge-ok'],
  empty: ['暂无数据', 'badge'], error: ['采集异常', 'badge badge-warn'], paused: ['已暂停', 'badge badge-warn']
}

// 设置：采集暂停/恢复 + 监听目录配置。
// 暂停/恢复只调用采集器已有入口；监听目录只写配置，重启软件后生效。
export default function SettingsTab({ showToast, onOpenAISettings }) {
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(true)
  const [roots, setRoots] = useState([])
  const [savedRoots, setSavedRoots] = useState([])
  const [disabledRoots, setDisabledRoots] = useState([])
  const [savedDisabledRoots, setSavedDisabledRoots] = useState([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [autoStart, setAutoStart] = useState(null)
  const refreshAutoStart = useCallback(async () => { try {const value=await getLifeLogAutostart();setAutoStart(value?.ok ? value : null)} catch {setAutoStart(null)} }, [])
  useEffect(() => { refreshAutoStart() }, [refreshAutoStart])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetchLifeLogCollectorStatus()
      if (res?.ok !== true) {
        setStatus(null)
        setError(res?.error || '读取采集状态失败')
      } else {
        setStatus(res)
        setRoots(res.configuredRoots || [])
        setSavedRoots(res.configuredRoots || [])
        setDisabledRoots(res.disabledRoots || [])
        setSavedDisabledRoots(res.disabledRoots || [])
        setError('')
      }
    } catch (e) {
      setStatus(null)
      setError(e?.message || '读取采集状态失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const dirty = useMemo(() => JSON.stringify(roots) !== JSON.stringify(savedRoots) || JSON.stringify(disabledRoots) !== JSON.stringify(savedDisabledRoots), [roots, savedRoots, disabledRoots, savedDisabledRoots])
  useUnsavedChanges(dirty)

  useEffect(() => {
    const timer = setInterval(() => {
      fetchLifeLogCollectorStatus().then((res) => { if (res?.ok) setStatus(res) }).catch(() => {})
    }, 10000)
    return () => clearInterval(timer)
  }, [])

  const toggle = async (action) => {
    setBusy(action)
    try {
      const res = action === 'pause' ? await pauseLifeLogCollector() : await resumeLifeLogCollector()
      if (res?.ok !== true) {
        showToast?.(res?.error || '操作失败', 'error')
      } else {
        showToast?.(action === 'pause' ? '采集已暂停' : '采集已恢复', 'success')
      }
      const updated = await fetchLifeLogCollectorStatus()
      if (updated?.ok) setStatus(updated)
    } catch (e) {
      showToast?.(e?.message || '操作失败', 'error')
    } finally {
      setBusy('')
    }
  }

  const handleAdd = async () => {
    try {
      const res = await pickFolder()
      if (!res || res.canceled || !res.path) return
      setRoots((list) => (list.includes(res.path) ? list : [...list, res.path]))
    } catch (e) {
      showToast?.(e?.message || '选择目录失败', 'error')
    }
  }

  const handleSave = async () => {
    setBusy('save')
    try {
      const res = await setLifeLogWatchRoots(roots, disabledRoots)
      if (res?.ok !== true) {
        showToast?.(res?.error || '保存失败', 'error')
      } else {
        setRoots(res.roots || [])
        setSavedRoots(res.roots || [])
        setDisabledRoots(res.disabledRoots || [])
        setSavedDisabledRoots(res.disabledRoots || [])
        showToast?.(res.restartRequired ? '已保存，重启软件后生效' : '监听目录已更新', 'success')
        await load()
      }
    } catch (e) {
      showToast?.(e?.message || '保存失败', 'error')
    } finally {
      setBusy('')
    }
  }

  const toggleBrowser = async () => {
    setBusy('browser')
    try {
      const res = await setLifeLogBrowserEnabled(!status?.browserEnabled)
      if (!res?.ok) showToast?.(res?.error || '设置失败', 'error')
      else showToast?.(res.restartRequired ? '设置已保存，重启后生效' : '浏览器采集设置已更新', 'success')
      const updated = await fetchLifeLogCollectorStatus()
      if (updated?.ok) setStatus(updated)
    } catch (e) { showToast?.(e?.message || '设置失败', 'error') }
    finally { setBusy('') }
  }

  const running = status?.running === true
  // 主进程返回的 state 是对象 { state, stateSince, awaySince, idleSeconds, suspended }
  const stateInfo = status?.state
  const stateKey = typeof stateInfo === 'string' ? stateInfo : stateInfo?.state
  const gate = status?.gate
  const idle = status?.health?.idle
  const paused = gate?.reason === 'manual' || stateKey === 'paused'

  return (
    <div className="space-y-5">
      {error && (
        <div className="card flex items-start gap-2 border-danger/40 p-4 text-sm text-danger">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <ChartCard
        title="采集状态"
        icon={<Settings size={15} />}
        action={
          <button type="button" onClick={load} disabled={loading} className="btn btn-secondary btn-icon btn-sm" aria-label="刷新">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        }
      >
        {loading && !status ? (
          <p className="flex items-center gap-2 py-4 text-xs text-text-tertiary">
            <Loader2 size={14} className="animate-spin" />
            正在读取…
          </p>
        ) : !running ? (
          <p className="py-4 text-xs text-text-tertiary">采集器尚未启动。</p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className={paused ? 'badge badge-warn' : 'badge badge-ok'}>{paused ? '已暂停' : '采集中'}</span>
              <span className="chip">当前状态：{STATE_LABELS[stateKey] || stateKey || '未知'}</span>
              {gate?.suspended && (
                <span className="chip">已停止采样：{GATE_REASONS[gate.reason] || gate.reason || '未知原因'}</span>
              )}
              {idle?.thresholdSeconds ? <span className="chip">空闲判定：{idle.thresholdSeconds} 秒无操作</span> : null}
              {stateKey === 'idle' && stateInfo?.idleSeconds != null && (
                <span className="chip">已空闲 {stateInfo.idleSeconds} 秒</span>
              )}
            </div>
            <p className="text-xs text-text-tertiary">
              暂停后不再记录窗口与文件变化；恢复时重新检测系统状态，不会把暂停期间算作活动。
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => toggle('pause')}
                disabled={paused || busy !== ''}
                className="btn btn-secondary btn-sm"
              >
                <Pause size={14} />
                暂停采集
              </button>
              <button
                type="button"
                onClick={() => toggle('resume')}
                disabled={!paused || busy !== ''}
                className="btn btn-primary btn-sm"
              >
                <Play size={14} />
                恢复采集
              </button>
            </div>
          </div>
        )}
      </ChartCard>

      {autoStart && <ChartCard title="开机启动" icon={<Settings size={15} />}><div className="flex items-center justify-between gap-4"><p className="text-xs text-text-secondary">开机静默启动后台并显示托盘，主界面按需打开。</p><button type="button" className="btn btn-secondary btn-sm" disabled={busy==='autostart'} onClick={async()=>{setBusy('autostart');try{const result=await setLifeLogAutostart(!autoStart.enabled);if(!result.ok)throw Error(result.error);setAutoStart(result)}catch(e){showToast?.(e.message,'error')}finally{setBusy('')}}}>{autoStart.enabled?'关闭':'开启'}</button></div>{autoStart.needsRepair && <p className="mt-2 text-xs text-warn">软件路径已变化，请重新启用以更新启动路径。 <button type="button" className="underline" onClick={async()=>{const result=await setLifeLogAutostart(true);if(result.ok)setAutoStart(result);else showToast?.(result.error,'error')}}>修复路径</button></p>}</ChartCard>}
      <AutoReportSettings showToast={showToast} onOpenAISettings={onOpenAISettings}/>
      <ChartCard title="采集通道" icon={<RefreshCw size={15} />}>
        <div className="space-y-2">
          {Object.entries(CHANNEL_NAMES).map(([key, label]) => {
            const channel = status?.channels?.[key]
            const [statusLabel, badge] = CHANNEL_STATUS[channel?.status] || ['读取中', 'badge']
            return (
              <div key={key} className="flex flex-wrap items-center gap-2 rounded-lg bg-bg px-3 py-2 text-xs">
                <span className="w-16 font-medium text-text-primary">{label}</span>
                <span className={badge}>{statusLabel}</span>
                <span className="text-text-secondary">今日 {channel?.count ?? '—'} 条</span>
                <span className="text-text-tertiary">最近 {channel?.lastAt ? new Date(channel.lastAt).toLocaleString() : '暂无记录'}</span>
                {channel?.error && <span className="text-warn" title={channel.error}>请检查采集器</span>}
              </div>
            )
          })}
          <p className="text-[11px] text-text-tertiary">Git 信息来自文件事件，非独立监听；计数为本机数据库中今天的记录。每 10 秒刷新。</p>
        </div>
      </ChartCard>

      <ChartCard title="浏览器 URL 采集" icon={<Shield size={15} />}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="max-w-xl space-y-1 text-xs text-text-secondary">
            <p>记录浏览器页面标题及网址，用于关联网页活动；关闭后立即停止采集。</p>
            {status?.browserEnvOverride && <p className="text-warn">环境变量控制了此开关，请先移除环境变量。</p>}
          </div>
          <button type="button" role="switch" aria-checked={status?.browserEnabled === true} onClick={toggleBrowser}
            disabled={!status || status.browserEnvOverride || busy !== ''}
            className={status?.browserEnabled ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}>
            {status?.browserEnabled ? '已开启' : '已关闭'}
          </button>
        </div>
      </ChartCard>

      <ChartCard
        title="文件监听目录"
        icon={<FolderOpen size={15} />}
        action={
          <div className="flex items-center gap-2">
            <button type="button" onClick={handleAdd} className="btn btn-secondary btn-sm">
              <FolderPlus size={14} />
              添加目录
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={!dirty || busy !== ''}
              className="btn btn-primary btn-sm"
            >
              {busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : null}
              保存
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-xs text-text-secondary">
            只记录这些目录里的文件变化（新增/修改/删除），用于统计「改了哪些项目」。
            不配置任何目录时，文件变化统计为空。
          </p>
          {status?.envOverride && (
            <p className="rounded-lg border border-warn/40 bg-warn-soft/40 p-2 text-xs text-warn">
              检测到环境变量 LIFELOG_FILE_WATCH_ROOTS，当前运行实际监听的目录以它为准，下面的配置在重启后才会生效。
            </p>
          )}
          {roots.length ? (
            <div className="space-y-1.5">
              {roots.map((p) => (
                <div key={p} className="flex items-center gap-2 rounded-lg bg-bg px-3 py-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-secondary" title={p}>
                    {p}
                  </span>
                  <button type="button" className="btn btn-secondary btn-sm" aria-label={`${disabledRoots.includes(p) ? '启用' : '停用'} ${p}`}
                    onClick={() => setDisabledRoots((list) => list.includes(p) ? list.filter((x) => x !== p) : [...list, p])}>
                    {disabledRoots.includes(p) ? '已停用' : '已启用'}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setRoots((list) => list.filter((x) => x !== p)); setDisabledRoots((list) => list.filter((x) => x !== p)) }}
                    className="btn btn-danger-ghost btn-icon btn-sm"
                    aria-label="移除该目录"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="rounded-lg bg-bg py-4 text-center text-xs text-text-tertiary">尚未配置监听目录</p>
          )}
          {dirty && <p className="text-xs text-warn">有未保存的修改</p>}
          {running && status?.effectiveRoots?.length > 0 && !status?.envOverride && (
            <p className="text-[11px] text-text-tertiary">
              本次运行正在监听：{status.effectiveRoots.join('、')}
            </p>
          )}
        </div>
      </ChartCard>

      <VisionSettings showToast={showToast} onOpenAISettings={onOpenAISettings} />

      <ChartCard title="隐私说明" icon={<Shield size={15} />}>
        <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-text-secondary">
          <li>记录内容：窗口标题、进程名、键鼠活动状态、已配置目录的文件变化。</li>
          <li>
            窗口和文件记录保存在本机。只有在你点击「生成草稿」或单独启用并授权视觉采集时，才会将对应数据发送给所选服务；视觉识别可能发送截图和 OCR 文字。
          </li>
          <li>汇总结果里保留「真实观测 / 规则推测 / 未知」标记，推测出来的内容不会被当成事实。</li>
        </ul>
      </ChartCard>
    </div>
  )
}
