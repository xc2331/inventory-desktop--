import { useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import { useCallback, useEffect, useState } from 'react'
import { Camera, Settings2, Shield, Sparkles, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react'
import { ChartCard } from '../StatisticsView'
import { getLifeLogVision, saveLifeLogVision, testLifeLogVisionProvider } from '../../lib/api'

const MODES = [
  { id: 'vision', name: '视觉理解', detail: '直接理解窗口画面，调用一次视觉服务' },
  { id: 'ocr_text', name: 'OCR + 文本', detail: '先提取文字，再交给文本服务整理' },
  { id: 'combined', name: '联合识别', detail: '结合画面与文字，适合复杂内容' }
]
const inputClass = 'w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-text-primary outline-none focus:border-primary'

export default function VisionSettings({ showToast, onOpenAISettings }) {
  const [data, setData] = useState(null)
  const [config, setConfig] = useState(null)
  const [blacklist, setBlacklist] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    try {
      const r = await getLifeLogVision()
      if (!r?.ok) throw new Error(r?.error || '读取失败')
      setData(r); setConfig(r.config); setBlacklist((r.config.blacklist || []).join('\n')); setConfirm(false); setError('')
    } catch (e) { setError(e.message || '读取失败') }
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    let live = true
    async function refreshProviders() {
      setConfirm(false)
      try {
        const r = await getLifeLogVision()
        if (!live || !r?.ok) return
        setData(r)
        setConfig(previous => {
          if (!previous) return r.config
          const next = { ...previous, uploadAuthorized: previous.uploadAuthorized && r.config.uploadAuthorized }
          for (const key of ['visualProviderId', 'ocrProviderId', 'textProviderId']) {
            if (!r.providers.some(p => p.id === next[key])) next[key] = ''
          }
          return next
        })
      } catch (e) { if (live) setError(e.message) }
    }
    window.addEventListener('ai:providers-saved', refreshProviders)
    return () => {
      live = false
      window.removeEventListener('ai:providers-saved', refreshProviders)
    }
  }, [])
  const update = (key, value) => {
    if (key.endsWith('ProviderId') || key === 'mode') setConfirm(false)
    setConfig(c => ({ ...c, [key]: value }))
  }
  const save = async () => {
    setBusy('save')
    try {
      const r = await saveLifeLogVision({ config: { ...config, blacklist: blacklist.split(/[\n,，]/).map(x => x.trim()).filter(Boolean) }, confirmUpload: confirm })
      if (!r?.ok) throw new Error(r?.error || '保存失败')
      showToast?.('视觉采集设置已保存', 'success'); await load()
    } catch (e) { showToast?.(e.message || '保存失败', 'error') }
    finally { setBusy('') }
  }
  const test = async (id) => {
    setBusy(`test:${id}`)
    try {
      const r = await testLifeLogVisionProvider(id)
      if (!r?.ok) throw new Error(r?.error || '连接失败')
      showToast?.('连接成功（未发送截图）', 'success')
    } catch (e) { showToast?.(e.message || '连接失败', 'error') }
    finally { setBusy('') }
  }
  const selector = (field, label) => (
    <label className="block space-y-1.5 text-xs text-text-secondary">
      <span className="font-medium">{label}</span>
      <div className="flex gap-2">
        <select className={inputClass} value={config[field]} onChange={e => update(field, e.target.value)}>
          <option value="">请选择服务</option>
          {(data?.providers || []).map(p => <option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}
        </select>
        <button type="button" className="btn btn-secondary btn-sm shrink-0" disabled={!config[field] || !!busy} onClick={() => test(config[field])}>{busy === `test:${config[field]}` ? '测试中…' : '测试连接'}</button>
      </div>
    </label>
  )
  useUnsavedChanges(!!config && (confirm || JSON.stringify(config) !== JSON.stringify(data.config)
    || blacklist !== (data.config.blacklist || []).join('\n')))
  if (!config) return error ? <p className="text-sm text-danger">{error}</p> : <p className="text-xs text-text-tertiary">正在读取视觉采集设置…</p>
  return (
    <div className="space-y-5">
      <ChartCard title="屏幕内容识别" icon={<Camera size={15} />} action={<span className={config.enabled ? 'badge badge-ok' : 'badge'}>{config.enabled ? '已启用' : '默认关闭'}</span>}>
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-text-secondary">低频采集当前前台窗口，帮助归纳具体工作。首次连续使用两分钟后采样；空闲、锁屏及暂停时停止。</p>
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-border bg-bg p-4">
            <span><span className="block text-sm font-medium text-text-primary">启用视觉采集</span><span className="mt-1 block text-xs text-text-tertiary">只采集当前前台窗口，保存后生效</span></span>
            <input type="checkbox" className="h-4 w-4 accent-emerald-600" checked={config.enabled} onChange={e => update('enabled', e.target.checked)} />
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1.5 text-xs text-text-secondary"><span>采样间隔（分钟）</span><input className={inputClass} type="number" min="2" max="1440" value={config.intervalMinutes} onChange={e => update('intervalMinutes', e.target.value)} /></label>
            <label className="space-y-1.5 text-xs text-text-secondary"><span>每日上限（张）</span><input className={inputClass} type="number" min="1" max="500" value={config.dailyLimit} onChange={e => update('dailyLimit', e.target.value)} /></label>
            <label className="space-y-1.5 text-xs text-text-secondary"><span>截图保留</span><select className={inputClass} value={config.retainHours} onChange={e => update('retainHours', Number(e.target.value))}><option value={0}>识别后删除</option><option value={1}>1 小时</option><option value={24}>24 小时</option><option value={168}>7 天</option></select></label>
          </div>
          <label className="block space-y-1.5 text-xs text-text-secondary"><span>排除应用（每行一个名称）</span><textarea className={`${inputClass} min-h-[72px]`} value={blacklist} onChange={e => setBlacklist(e.target.value)} placeholder="例如：密码管理器" /></label>
        </div>
      </ChartCard>
      <ChartCard title="识别方式与服务" icon={<Sparkles size={15} />} action={<button type="button" onClick={onOpenAISettings} className="btn btn-secondary btn-sm"><Settings2 size={14} />管理 AI 服务</button>}>
        <div className="space-y-4">
          <div className="grid gap-2 md:grid-cols-3">{MODES.map(m => <button key={m.id} type="button" onClick={() => update('mode', m.id)} className={`rounded-xl border p-3 text-left transition-colors ${config.mode === m.id ? 'border-primary bg-primary/10' : 'border-border bg-bg hover:border-primary/40'}`}><span className="block text-sm font-medium text-text-primary">{m.name}</span><span className="mt-1 block text-xs leading-relaxed text-text-tertiary">{m.detail}</span></button>)}</div>
          <label className="flex items-center gap-2 text-xs text-text-secondary"><input type="checkbox" className="accent-emerald-600" checked={config.ocrEnabled} onChange={e => update('ocrEnabled', e.target.checked)} />启用 OCR 服务（可选）</label>
          <div className="grid gap-3 md:grid-cols-2">
            {config.mode !== 'ocr_text' && selector('visualProviderId', '视觉服务')}
            {config.mode !== 'vision' && selector('ocrProviderId', 'OCR 服务')}
            {config.mode !== 'vision' && selector('textProviderId', '文本整理服务')}
          </div>
          <p className="text-xs leading-relaxed text-text-tertiary">服务地址、模型和密钥复用“管理 AI 服务”，可分别选择局域网或在线的 OpenAI 兼容接口；OCR 服务需支持图片输入。连接测试只访问模型列表，不发送截图。{data?.lightMode ? '待分析截图在本机加密缓存，默认最长 24 小时，识别成功后立即删除。' : '选择保留截图时，图片以本机缓存文件保存，未单独加密。'}</p>
          <label className="flex items-start gap-2 rounded-xl border border-warn/30 bg-warn-soft/30 p-3 text-xs leading-relaxed text-text-secondary"><input type="checkbox" className="mt-0.5 accent-emerald-600" checked={config.uploadAuthorized} onChange={e => update('uploadAuthorized', e.target.checked)} /><span>允许将截图或 OCR 文字发送给上方所选服务。服务配置改变后需要重新授权；进行中的请求无法撤回。</span></label>
          {config.enabled && config.uploadAuthorized && <label className="flex items-start gap-2 text-xs text-text-secondary"><input type="checkbox" className="mt-0.5 accent-emerald-600" checked={confirm} onChange={e => setConfirm(e.target.checked)} /><span>我已核对本次选择的服务，确认授权。</span></label>}
          <div className="flex justify-end"><button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={save}>{busy === 'save' ? <Loader2 size={14} /> : <CheckCircle2 size={14} />}保存视觉设置</button></div>
        </div>
      </ChartCard>
      <ChartCard title="运行状态" icon={<Shield size={15} />} action={<button type="button" className="btn btn-secondary btn-sm" onClick={load}>刷新</button>}>
        <div className="flex flex-wrap gap-2 text-xs"><span className="chip">今日采样 {data?.status?.count ?? 0} 张</span><span className="chip">API 调用 {data?.status?.calls ?? 0} 次</span><span className="chip">{data?.status?.busy ? '识别中' : '等待采样'}</span>{data?.status?.lastAt && <span className="chip">最近 {new Date(data.status.lastAt).toLocaleString()}</span>}</div>
        {data?.status?.last && <p className="mt-2 text-xs text-text-tertiary">最近耗时 {((data.status.last.duration_ms || 0) / 1000).toFixed(1)} 秒 · 主进程 CPU {Math.round(data.status.last.cpu_ms || 0)} 毫秒 · 内存变化 {((data.status.last.rss_delta || 0) / 1048576).toFixed(1)} MB（非峰值）</p>}
        {data?.status?.lastError && <p className="mt-3 flex items-center gap-1 text-xs text-warn"><AlertTriangle size={14} />{data.status.lastError}</p>}
        {config.enabled && !config.uploadAuthorized && <p className="mt-3 flex items-center gap-1 text-xs text-warn"><AlertTriangle size={14} />服务配置已变化或未授权，采集已停止；请核对并重新授权。</p>}
        {(data?.recent || []).slice(0, 3).map(r => <div key={r.id} className="mt-3 rounded-lg bg-bg p-3 text-xs text-text-secondary"><div className="flex justify-between gap-2"><span>{r.app || '未知应用'} · {new Date(r.ts).toLocaleString()}</span><span>{({complete: '模型推断', pending: '等待分析', expired: '已过期', error: '识别失败'})[r.status] || '状态未知'}</span></div><p className="mt-1 text-text-primary">{r.result?.inferred?.theme || r.error || (r.status === 'pending' ? '等待空闲分析' : '未识别主题')}</p><p className="mt-1 text-text-tertiary">{r.result?.inferred?.content || '具体内容待确认'}</p>{r.result?.inferred && <p className="mt-2 leading-relaxed text-text-tertiary">{[['项目', 'project'], ['文档', 'document'], ['操作', 'action'], ['可能进展', 'progress'], ['模型置信度', 'confidence']].filter(([, key]) => r.result.inferred[key]).map(([label, key]) => `${label}：${r.result.inferred[key]}`).join(' · ')}</p>}</div>)}
      </ChartCard>
    </div>
  )
}
