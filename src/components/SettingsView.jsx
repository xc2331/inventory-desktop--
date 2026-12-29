import { allowDiscard, useUnsavedChanges } from '../hooks/useUnsavedChanges'
import { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import { Sun, Moon, Monitor, Folder, MapPin, Upload, FileJson, FileSpreadsheet, ChevronRight, FolderOpen, RotateCcw, KeyRound, RefreshCw, Copy, Check, Globe, Save, AlertTriangle, Sparkles, Minimize2, X, Download, Rocket, Loader2, ScrollText, Cpu, Smartphone, ChevronDown, ChevronUp, Zap, Eye, EyeOff, Plus, Trash2 } from 'lucide-react'
import { useI18n, LANGS } from '../lib/i18n'
import { getSettings, setSettings, getApiToken, resetApiToken, setApiConfig, getAIConfig, setAIConfig, fetchAIModels, testAIConnection } from '../lib/api'
import { cn } from '../lib/cn'
import PageHeader from './PageHeader'
import RELEASE_NOTES from '../../release-notes.json'

const THEMES = [
  { code: 'light', icon: Sun, labelKey: 'settings_theme_light' },
  { code: 'dark', icon: Moon, labelKey: 'settings_theme_dark' },
  { code: 'system', icon: Monitor, labelKey: 'settings_theme_system' }
]

export default function SettingsView({
  aiOnly = false,
  theme,
  animations,
  closeAction,
  onChangeTheme,
  onChangeAnimations,
  onChangeCloseAction,
  onBack,
  onChangeLang,
  onChangeDataDir,
  onResetDataDir,
  onManageCategories,
  onManageLocations,
  onRebuildMeta,
  onExportJSON,
  onExportCSV,
  onImport,
  updaterInfo,
  isCheckingUpdate,
  onChangeUpdateSource,
  onChangeAutoCheckUpdate,
  onCheckUpdate
}) {
  const { t, lang } = useI18n()
  const [lightMode, setLightMode] = useState(null)
  const [dataDir, setDataDir] = useState('')
  const [defaultDataDir, setDefaultDataDir] = useState('')
  const [apiInfo, setApiInfo] = useState(null)
  const [apiForm, setApiForm] = useState({ port: 3001, host: '127.0.0.1', lanMode: false, token: '' })
  const [copied, setCopied] = useState(false)
  const [apiSaved, setApiSaved] = useState(false)
  const [apiError, setApiError] = useState('')
  const [aiProviders, setAiProviders] = useState([])
  const [aiSelectedId, setAiSelectedId] = useState('')
  const [aiBaseline,setAiBaseline] = useState(null)
  const [aiSaved, setAiSaved] = useState(false)
  const [aiShowKeyIds, setAiShowKeyIds] = useState(new Set())
  const [aiModelsMap, setAiModelsMap] = useState({})
  const [aiFetchLoading, setAiFetchLoading] = useState({})
  const [aiFetchError, setAiFetchError] = useState({})
  const [aiTestLoading, setAiTestLoading] = useState(false)
  const [aiTestResult, setAiTestResult] = useState(null)
  const [aiError, setAiError] = useState(null)
  const [rebuilding, setRebuilding] = useState(false)
  const [materialDoubleClick, setMaterialDoubleClick] = useState('ask')
  const aiDirty = aiBaseline != null && aiBaseline !== JSON.stringify([aiProviders, aiSelectedId])
  const apiDirty = !!apiInfo && (Number(apiForm.port) !== (apiInfo.port || 3001) || !!apiForm.lanMode !== !!apiInfo.lanMode || apiForm.token !== (apiInfo.token || ''))
  useUnsavedChanges(aiDirty || apiDirty)
  const [materialSaved, setMaterialSaved] = useState(false)

  useEffect(() => {
    if (aiOnly) return
    getSettings().then((s) => {
      setLightMode(s.runtimeLightMode === true)
      setDataDir(s.dataDir || '')
      setDefaultDataDir(s.defaultDataDir || '')
      const action = s.materialDoubleClickAction
      const valid = action === 'openFile' || action === 'openFolder' || action === 'ask'
      setMaterialDoubleClick(valid ? action : 'ask')
    }).catch(() => {
      setDefaultDataDir('')
      setMaterialDoubleClick('ask')
    })
    getApiToken().then((info) => {
      setApiInfo(info)
      setApiForm({
        port: info.port || 3001,
        host: info.host || '127.0.0.1',
        lanMode: info.lanMode || false,
        token: info.token || ''
      })
    }).catch(() => {
      setApiForm({ port: 3001, host: '127.0.0.1', lanMode: false, token: '' })
    })
  }, [aiOnly])

  useEffect(() => {
    getAIConfig().then((c) => {
      setAiProviders(Array.isArray(c.providers) ? c.providers : [])
      setAiSelectedId(c.selectedId || '')
      setAiBaseline(JSON.stringify([Array.isArray(c.providers) ? c.providers : [], c.selectedId || '']))
    }).catch(() => {
      setAiProviders([])
      setAiSelectedId('')
    })
  }, [])

  const handleCopyToken = async () => {
    if (!apiInfo?.token) return
    try {
      await navigator.clipboard.writeText(apiInfo.token)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch (e) {
      /* ignore */
    }
  }

  const handleRefreshToken = async () => {
    const next = await resetApiToken()
    setApiInfo(next)
    setApiError('')
    setApiForm((f) => ({ ...f, token: next.token }))
    setCopied(false)
    setApiSaved(false)
  }

  const handleSaveApiConfig = async () => {
    setApiError('')
    const port = Number(apiForm.port)
    if (!Number.isInteger(port) || port <= 0 || port >= 65536) {
      setApiError(t('settings_agentApi_portPlaceholder'))
      return
    }
    if (!apiForm.token || apiForm.token.trim().length < 8) {
      setApiError(t('settings_agentApi_tokenTooShort'))
      return
    }
    const next = await setApiConfig({
      port,
      host: apiForm.lanMode ? '0.0.0.0' : '127.0.0.1',
      lanMode: apiForm.lanMode,
      token: apiForm.token.trim()
    })
    setApiInfo(next)
    setApiSaved(!next.listenError)
    setTimeout(() => setApiSaved(false), 1500)
  }

  const updateProvider = (id, patch) => {
    setAiProviders((list) =>
      list.map((p) => (p.id === id ? { ...p, ...patch } : p))
    )
  }

  const addProvider = () => {
    const id = crypto.randomUUID()
    setAiProviders((list) => [
      ...list,
      { id, name: '', baseUrl: '', key: '', model: 'gpt-4o-mini' }
    ])
    setAiSelectedId(id)
  }

  const removeProvider = (id) => {
    setAiProviders((list) => list.filter((p) => p.id !== id))
    if (aiSelectedId === id) {
      setAiSelectedId('')
    }
  }

  const handleSaveAIConfig = async () => {
    setAiError(null)
    try {
      const providers = aiProviders.map((p) => ({
        id: p.id,
        name: p.name?.trim() || '未命名',
        baseUrl: p.baseUrl?.trim() || '',
        key: p.key?.trim() || '',
        model: p.model?.trim() || 'gpt-4o-mini'
      }))
      const selectedId = aiSelectedId
      const next = await setAIConfig({ providers, selectedId })
      setAiProviders(next.providers || [])
      setAiSelectedId(next.selectedId || '')
      setAiBaseline(JSON.stringify([next.providers || [], next.selectedId || '']))
      window.dispatchEvent(new Event('ai:providers-saved'))
      setAiSaved(true)
      setTimeout(() => setAiSaved(false), 1500)
    } catch (e) {
      setAiError(e.message || 'unknown')
      setTimeout(() => setAiError(null), 8000)
    }
  }

  const toggleShowKey = (id) => {
    setAiShowKeyIds((set) => {
      const next = new Set(set)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleFetchModels = async (providerId) => {
    setAiFetchError((err) => ({ ...err, [providerId]: '' }))
    setAiFetchLoading((load) => ({ ...load, [providerId]: true }))
    try {
      // 先把当前列表保存一次，确保主进程能读到最新 key/baseUrl
      await handleSaveAIConfig()
      const res = await fetchAIModels(providerId)
      if (!res.ok) {
        setAiFetchError((err) => ({ ...err, [providerId]: t('ai_fetchModels_fail', { msg: res.error || 'unknown' }) }))
        setAiModelsMap((map) => ({ ...map, [providerId]: [] }))
      } else if (!res.models || res.models.length === 0) {
        setAiFetchError((err) => ({ ...err, [providerId]: t('ai_fetchModels_empty') }))
        setAiModelsMap((map) => ({ ...map, [providerId]: [] }))
      } else {
        setAiModelsMap((map) => ({ ...map, [providerId]: res.models }))
        const p = aiProviders.find((x) => x.id === providerId)
        if (p && !res.models.includes(p.model?.trim())) {
          updateProvider(providerId, { model: res.models[0] })
        }
      }
    } catch (e) {
      setAiFetchError((err) => ({ ...err, [providerId]: t('ai_fetchModels_fail', { msg: e.message || 'unknown' }) }))
      setAiModelsMap((map) => ({ ...map, [providerId]: [] }))
    } finally {
      setAiFetchLoading((load) => ({ ...load, [providerId]: false }))
    }
  }

  const handleTestConnection = async () => {
    setAiTestLoading(true)
    setAiTestResult(null)
    try {
      const res = await testAIConnection(aiSelectedId || undefined)
      if (res.ok) {
        setAiTestResult(t('settings_testSuccess'))
      } else {
        setAiTestResult(t('settings_testFailed', { msg: res.error || 'unknown' }))
      }
      setTimeout(() => setAiTestResult(null), 3000)
    } catch (e) {
      setAiTestResult(t('settings_testFailed', { msg: e.message || 'unknown' }))
      setTimeout(() => setAiTestResult(null), 3000)
    } finally {
      setAiTestLoading(false)
    }
  }

  const handleRebuildMeta = async () => {
    if (rebuilding || !onRebuildMeta) return
    setRebuilding(true)
    try {
      await onRebuildMeta()
    } finally {
      setRebuilding(false)
    }
  }

  const handleMaterialDoubleClickChange = async (action) => {
    setMaterialDoubleClick(action)
    try {
      await setSettings({ materialDoubleClickAction: action, materialDoubleClickPrefAsked: true })
      setMaterialSaved(true)
      setTimeout(() => setMaterialSaved(false), 1500)
    } catch (e) {
      /* ignore */
    }
  }

  return (
    <div className="flex h-full w-full flex-col bg-bg">
      <PageHeader title={t(aiOnly ? 'settings_aiVision' : 'settings_title')} onBack={onBack && (()=>{ if (allowDiscard(aiDirty || apiDirty)) onBack() })} />

      <main className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto p-5">
        <div className="space-y-4">
          {!aiOnly && <>
          {/* 数据管理 */}
          <Section title={t('settings_dataManage')}>
            <div className="space-y-2">
              <ManageRow
                icon={<Folder size={18} />}
                title={t('settings_manageCategories')}
                desc={t('settings_manageCategories_desc')}
                onClick={onManageCategories}
              />
              <ManageRow
                icon={<MapPin size={18} />}
                title={t('settings_manageLocations')}
                desc={t('settings_manageLocations_desc')}
                onClick={onManageLocations}
              />
              <ManageRow
                icon={rebuilding ? <Loader2 size={18} className="animate-spin" /> : <RefreshCw size={18} />}
                title={t('settings_rebuildMeta')}
                desc={t('settings_rebuildMeta_desc')}
                onClick={handleRebuildMeta}
              />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <DataBtn icon={<Upload size={15} />} onClick={onImport}>{t('btn_import')} JSON</DataBtn>
              <DataBtn icon={<FileJson size={15} />} onClick={onExportJSON}>{t('export_json')}</DataBtn>
              <DataBtn icon={<FileSpreadsheet size={15} />} onClick={onExportCSV}>{t('export_csv')}</DataBtn>
            </div>
          </Section>

          {/* 语言 */}
          <Section title={t('settings_language')}>
            <div className="flex flex-wrap gap-2">
              {LANGS.map((l) => (
                <SelectChip key={l.code} active={lang === l.code} onClick={() => onChangeLang(l.code)}>
                  {l.label}
                </SelectChip>
              ))}
            </div>
          </Section>

          {/* 主题 */}
          <Section title={t('settings_theme')}>
            <div className="grid grid-cols-3 gap-2">
              {THEMES.map((th) => {
                const Icon = th.icon
                const active = theme === th.code
                return (
                  <motion.button
                    key={th.code}
                    whileTap={{ scale: 0.96 }}
                    onClick={() => onChangeTheme(th.code)}
                    className={cn(
                      'relative flex flex-col items-center gap-2 rounded-xl border px-3 py-4 text-sm font-medium transition-smooth',
                      active
                        ? 'border-primary bg-primary-soft text-primary'
                        : 'border-border bg-surface text-text-secondary hover:bg-surface-hover'
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="theme-active"
                        transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                        className="absolute inset-0 rounded-xl bg-primary-soft"
                      />
                    )}
                    <Icon size={20} className="relative" />
                    <span className="relative">{t(th.labelKey)}</span>
                  </motion.button>
                )
              })}
            </div>
          </Section>

          {/* 动效开关 */}
          <Section title={t('settings_animation')} desc={t('settings_animation_desc')}>
            <div className="grid grid-cols-2 gap-2">
              <motion.button
                whileTap={{ scale: 0.96 }}
                onClick={() => onChangeAnimations(true)}
                className={cn(
                  'relative flex items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-medium transition-smooth',
                  animations
                    ? 'border-primary bg-primary-soft text-primary'
                    : 'border-border bg-surface text-text-secondary hover:bg-surface-hover'
                )}
              >
                <Sparkles size={18} />
                {t('settings_animation_on')}
              </motion.button>
              <motion.button
                whileTap={{ scale: 0.96 }}
                onClick={() => onChangeAnimations(false)}
                className={cn(
                  'relative flex items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-medium transition-smooth',
                  !animations
                    ? 'border-primary bg-primary-soft text-primary'
                    : 'border-border bg-surface text-text-secondary hover:bg-surface-hover'
                )}
              >
                <Monitor size={18} />
                {t('settings_animation_off')}
              </motion.button>
            </div>
          </Section>

          {/* 关闭行为 */}
          {lightMode !== null && <Section title={t('settings_closeAction')} desc={t(lightMode ? 'settings_lightClose_desc' : 'settings_closeAction_desc')}>
            <div className="grid grid-cols-2 gap-2">
              <motion.button
                whileTap={{ scale: 0.96 }}
                onClick={() => onChangeCloseAction('minimize')}
                className={cn(
                  'flex flex-col items-center gap-2 rounded-xl border px-3 py-4 text-sm font-medium transition-smooth',
                  (closeAction === 'minimize' || (lightMode && !closeAction))
                    ? 'border-primary bg-primary-soft text-primary'
                    : 'border-border bg-surface text-text-secondary hover:bg-surface-hover'
                )}
              >
                <Minimize2 size={18} />
                {t(lightMode ? 'settings_lightClose_background' : 'settings_closeAction_minimize')}
              </motion.button>
              <motion.button
                whileTap={{ scale: 0.96 }}
                onClick={() => onChangeCloseAction('quit')}
                className={cn(
                  'flex flex-col items-center gap-2 rounded-xl border px-3 py-4 text-sm font-medium transition-smooth',
                  closeAction === 'quit'
                    ? 'border-primary bg-primary-soft text-primary'
                    : 'border-border bg-surface text-text-secondary hover:bg-surface-hover'
                )}
              >
                <X size={18} />
                {t('settings_closeAction_quit')}
              </motion.button>
            </div>
            <p className="mt-3 flex items-start gap-1.5 text-xs text-text-tertiary/80">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              {t(lightMode ? 'settings_lightClose_note' : 'closeAction_note')}
            </p>
          </Section>}

          {/* 电子材料库 */}
          <Section title={t('settings_materials')}>
            <div className="space-y-2">
              {['openFile', 'openFolder'].map((action) => (
                <label
                  key={action}
                  className={cn(
                    'flex cursor-pointer items-center justify-between rounded-xl border px-3.5 py-3 text-sm transition-smooth',
                    materialDoubleClick === action
                      ? 'border-primary bg-primary-soft'
                      : 'border-border bg-bg hover:bg-surface-hover'
                  )}
                >
                  <span className={cn('font-medium', materialDoubleClick === action ? 'text-primary' : 'text-text-secondary')}>
                    {t(`materials_doubleClick_${action}`)}
                  </span>
                  <input
                    type="radio"
                    name="material-double-click"
                    value={action}
                    checked={materialDoubleClick === action}
                    onChange={() => handleMaterialDoubleClickChange(action)}
                    className="h-4 w-4 accent-primary"
                  />
                </label>
              ))}
            </div>
            <p className="mt-3 flex items-center gap-1.5 text-xs text-text-tertiary/80">
              {materialSaved ? <Check size={13} className="text-primary" /> : <Smartphone size={13} />}
              {materialSaved ? t('toast_settingsSaved') : t('settings_materials_doubleClick')}
            </p>
          </Section>

          {/* 数据目录 */}
          <Section title={t('settings_dataDir')} desc={t('settings_dataDir_desc')}>
            <div className="mb-3 space-y-1.5 rounded-xl bg-bg px-3.5 py-2.5 text-sm">
              <div className="flex items-center gap-2 text-text-secondary">
                <FolderOpen size={15} className="shrink-0 text-text-tertiary" />
                <span className="truncate font-medium">{dataDir ? dataDir : defaultDataDir}</span>
              </div>
              {!dataDir && defaultDataDir && (
                <p className="pl-[1.375rem] text-xs text-text-tertiary">{t('settings_dataDir_default')}</p>
              )}
            </div>
            <div className="flex gap-2">
              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={onChangeDataDir}
                className="flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3.5 py-2 text-sm font-medium text-text-secondary transition-smooth hover:bg-surface-hover"
              >
                <Folder size={15} />
                {t('settings_btn_changeDir')}
              </motion.button>
              {dataDir && (
                <motion.button
                  whileTap={{ scale: 0.97 }}
                  onClick={onResetDataDir}
                  className="flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3.5 py-2 text-sm font-medium text-text-tertiary transition-smooth hover:bg-surface-hover"
                >
                  <RotateCcw size={15} />
                  {t('settings_btn_resetDir')}
                </motion.button>
              )}
            </div>
          </Section>

          {/* Agent API */}
          <Section title={t('settings_agentApi')} desc={t('settings_agentApi_desc')}>
            <div className="space-y-3">
              {/* 端口 */}
              <div className="flex items-center gap-3 rounded-xl bg-bg px-3.5 py-2.5 text-sm">
                <KeyRound size={15} className="shrink-0 text-text-tertiary" />
                <span className="w-20 shrink-0 text-text-tertiary">{t('settings_agentApi_port')}</span>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={apiForm.port}
                  onChange={(e) => setApiForm((f) => ({ ...f, port: e.target.value }))}
                  placeholder={t('settings_agentApi_portPlaceholder')}
                  className="input h-8 w-24 text-xs"
                />
              </div>

              {/* 局域网开关 */}
              <label className="flex cursor-pointer items-center justify-between rounded-xl bg-bg px-3.5 py-2.5 text-sm">
                <span className="flex items-center gap-2 text-text-secondary">
                  <Globe size={15} className="text-text-tertiary" />
                  {t('settings_agentApi_lanMode')}
                </span>
                <input
                  type="checkbox"
                  checked={apiForm.lanMode}
                  onChange={(e) => setApiForm((f) => ({ ...f, lanMode: e.target.checked }))}
                  className="h-4 w-4 accent-primary"
                />
              </label>
              {apiForm.lanMode && (
                <p className="flex items-start gap-1.5 text-xs text-warn">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  {t('settings_agentApi_lanMode_desc')}
                </p>
              )}

              {/* Token */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-3 rounded-xl bg-bg px-3.5 py-2.5 text-sm">
                  <KeyRound size={15} className="shrink-0 text-text-tertiary" />
                  <span className="w-20 shrink-0 text-text-tertiary">{t('settings_agentApi_token')}</span>
                  <input
                    type="text"
                    value={apiForm.token}
                    onChange={(e) => setApiForm((f) => ({ ...f, token: e.target.value }))}
                    placeholder={t('settings_agentApi_tokenPlaceholder')}
                    className="input h-8 flex-1 text-xs font-mono"
                  />
                  <motion.button
                    whileTap={{ scale: 0.95 }}
                    onClick={handleCopyToken}
                    title={t('settings_agentApi_copy')}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-tertiary transition-smooth hover:bg-surface-hover hover:text-text-primary"
                  >
                    {copied ? <Check size={14} className="text-primary" /> : <Copy size={14} />}
                  </motion.button>
                  <motion.button
                    whileTap={{ scale: 0.95 }}
                    onClick={handleRefreshToken}
                    title={t('settings_agentApi_refresh')}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-tertiary transition-smooth hover:bg-surface-hover hover:text-text-primary"
                  >
                    <RefreshCw size={14} />
                  </motion.button>
                </div>
              </div>

              {apiInfo?.listenError && (
                <p role="alert" className="text-xs leading-relaxed text-danger">
                  {t(apiInfo.listenError === 'EADDRINUSE' ? 'settings_agentApi_busy' : 'settings_agentApi_failed', { port: apiInfo.port })}
                </p>
              )}
              {apiError && <p className="text-xs text-danger">{apiError}</p>}

              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={handleSaveApiConfig}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-sm font-medium text-white shadow-sm transition-smooth hover:bg-primary-hover"
              >
                {apiSaved ? <Check size={15} /> : <Save size={15} />}
                {apiSaved ? t('settings_agentApi_saved') : t('settings_agentApi_save')}
              </motion.button>
            </div>
          </Section>

          {/* 软件更新 */}
          <Section title={t('settings_update')} desc={t('settings_update_desc')}>
            <div className="space-y-3">
              {/* 当前版本 + 检查按钮 */}
              <div className="flex items-center justify-between rounded-xl bg-bg px-3.5 py-2.5 text-sm">
                <div className="flex items-center gap-2 text-text-secondary">
                  <Rocket size={15} className="shrink-0 text-text-tertiary" />
                  <span>{t('settings_update_current')}</span>
                  <span className="font-mono font-medium text-text-primary">
                    {updaterInfo?.currentVersion
                      ? `v${updaterInfo.currentVersion}`
                      : (
                        <span className="inline-flex items-center gap-1 text-text-tertiary">
                          <Loader2 size={12} className="animate-spin" />
                          加载中
                        </span>
                      )}
                  </span>
                </div>
                <motion.button
                  whileTap={{ scale: isCheckingUpdate ? 1 : 0.97 }}
                  onClick={onCheckUpdate}
                  disabled={isCheckingUpdate || !updaterInfo?.currentVersion}
                  className={cn(
                    'flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium transition-smooth',
                    isCheckingUpdate
                      ? 'cursor-not-allowed bg-surface text-text-tertiary'
                      : 'bg-surface text-text-secondary hover:bg-surface-hover'
                  )}
                >
                  {isCheckingUpdate ? (
                    <>
                      <Loader2 size={13} className="animate-spin" />
                      <span>检查中…</span>
                    </>
                  ) : (
                    <>
                      <Download size={13} />
                      {t('update_btn_check')}
                    </>
                  )}
                </motion.button>
              </div>

              {/* 更新源 */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-text-secondary">{t('settings_update_source')}</label>
                <select
                  value={updaterInfo?.source || ''}
                  onChange={(e) => onChangeUpdateSource(e.target.value)}
                  className="input h-9 w-full text-sm"
                  disabled={!updaterInfo?.sources?.length}
                >
                  {!updaterInfo?.sources?.length && (
                    <option value="">加载中…</option>
                  )}
                  {(updaterInfo?.sources || []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                      {updaterInfo?.source === m.id ? ' ✓' : ''}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-text-tertiary">
                  首选源失败后，会自动尝试其他源。
                </p>
              </div>

              {/* 自动检查开关 */}
              <label className="flex cursor-pointer items-center justify-between rounded-xl bg-bg px-3.5 py-2.5 text-sm">
                <span className="flex items-center gap-2 text-text-secondary">
                  <RefreshCw size={15} className="text-text-tertiary" />
                  {t('settings_update_autoCheck')}
                </span>
                <input
                  type="checkbox"
                  checked={updaterInfo?.autoCheck !== false}
                  onChange={(e) => onChangeAutoCheckUpdate(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
              </label>
            </div>
          </Section>

          </>}

          {/* AI 视觉识别配置 */}
          <Section title={t('settings_aiVision')} desc={t('settings_aiVision_desc')}>
            <div className="space-y-3">
              {aiProviders.length === 0 && (
                <p className="text-xs text-text-tertiary">{t('settings_aiVision_empty')}</p>
              )}

              {aiProviders.map((p) => {
                const isSelected = aiSelectedId === p.id
                const showKey = aiShowKeyIds.has(p.id)
                const models = aiModelsMap[p.id] || []
                const fetching = aiFetchLoading[p.id]
                const fetchErr = aiFetchError[p.id]
                return (
                  <div
                    key={p.id}
                    className={cn(
                      'rounded-xl border bg-bg p-3 transition-smooth',
                      isSelected ? 'border-primary' : 'border-border'
                    )}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="ai-provider"
                          checked={isSelected}
                          onChange={() => setAiSelectedId(p.id)}
                          className="h-4 w-4 accent-primary"
                          title={t('settings_aiVision_useThis')}
                        />
                        <input
                          type="text"
                          value={p.name}
                          onChange={(e) => updateProvider(p.id, { name: e.target.value })}
                          placeholder={t('settings_aiVision_namePlaceholder')}
                          className="input h-8 w-28 text-xs"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        {isSelected && (
                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.95 }}
                            onClick={handleTestConnection}
                            disabled={aiTestLoading || !p.baseUrl?.trim() || !p.key?.trim()}
                            title={t('settings_testConnection')}
                            className="flex items-center gap-1 rounded-lg border border-border bg-bg px-2 py-1 text-[11px] font-medium text-text-secondary transition-smooth hover:border-primary hover:text-primary disabled:opacity-50"
                          >
                            {aiTestLoading ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                            {aiTestLoading ? t('ai_recognize_loading') : t('settings_testConnection')}
                          </motion.button>
                        )}
                        <motion.button
                          whileTap={{ scale: 0.95 }}
                          onClick={() => removeProvider(p.id)}
                          title={t('settings_aiVision_remove')}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-text-tertiary transition-smooth hover:bg-danger-soft hover:text-danger"
                        >
                          <Trash2 size={14} />
                        </motion.button>
                      </div>
                    </div>

                    {isSelected && aiTestResult && (
                      <div
                        className={cn(
                          'mb-2 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs',
                          aiTestResult === t('settings_testSuccess')
                            ? 'bg-accent-soft text-accent'
                            : 'bg-danger-soft text-danger'
                        )}
                      >
                        <Check size={12} />
                        {aiTestResult}
                      </div>
                    )}

                    <div className="space-y-2">
                      <input
                        type="text"
                        value={p.baseUrl}
                        onChange={(e) => updateProvider(p.id, { baseUrl: e.target.value })}
                        placeholder={t('settings_aiVision_baseUrl')}
                        className="input h-8 w-full text-xs"
                      />
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={p.model}
                          onChange={(e) => updateProvider(p.id, { model: e.target.value })}
                          placeholder={t('settings_aiVision_modelPlaceholder')}
                          className="input h-8 flex-1 text-xs"
                        />
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.95 }}
                          onClick={() => handleFetchModels(p.id)}
                          disabled={fetching || !p.baseUrl?.trim() || !p.key?.trim()}
                          title={t('ai_fetchModels')}
                          className={cn(
                            'flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-smooth',
                            fetching || !p.baseUrl?.trim() || !p.key?.trim()
                              ? 'cursor-not-allowed border-border bg-surface text-text-tertiary'
                              : 'border-border bg-surface text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                          )}
                        >
                          {fetching ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                          {fetching ? t('ai_fetchModels_loading') : t('ai_fetchModels')}
                        </motion.button>
                      </div>
                      <div className="flex items-center gap-2">
                        <label className="w-16 shrink-0 text-[10px] text-text-tertiary">
                          {t('settings_aiVision_imageFormat', { defaultValue: '图片格式' })}
                        </label>
                        <select
                          value={p.imageFormat || 'auto'}
                          onChange={(e) => updateProvider(p.id, { imageFormat: e.target.value })}
                          className="input h-8 flex-1 text-xs"
                          title="auto=OpenAI data URL; data_url=同auto; image_url=裸base64; image_base64=Qwen/GLM {type:'image',image:'XXX'}"
                        >
                          <option value="auto">auto (OpenAI data URL 默认)</option>
                          <option value="data_url">data_url (data:image/...;base64,XXX)</option>
                          <option value="image_url">image_url (裸 base64，无前缀)</option>
                          <option value="image_base64">image_base64 (Qwen/GLM 风格)</option>
                        </select>
                      </div>
                      {models.length > 0 && (
                        <select
                          value={p.model}
                          onChange={(e) => updateProvider(p.id, { model: e.target.value })}
                          className="input h-8 w-full text-xs"
                        >
                          {models.map((m) => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                      )}
                      {fetchErr && <p className="text-xs text-danger">{fetchErr}</p>}

                      <div className="flex items-center gap-2">
                        <input
                          type={showKey ? 'text' : 'password'}
                          value={p.key}
                          onChange={(e) => updateProvider(p.id, { key: e.target.value })}
                          placeholder={t('settings_aiVision_key')}
                          className="input h-8 flex-1 text-xs font-mono"
                        />
                        <motion.button
                          whileTap={{ scale: 0.95 }}
                          onClick={() => toggleShowKey(p.id)}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-tertiary transition-smooth hover:bg-surface-hover hover:text-text-primary"
                        >
                          {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                        </motion.button>
                      </div>
                    </div>
                  </div>
                )
              })}

              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={addProvider}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-border bg-surface px-3.5 py-2 text-sm font-medium text-text-secondary transition-smooth hover:bg-surface-hover"
              >
                <Plus size={15} />
                {t('settings_aiVision_add')}
              </motion.button>

              {aiError && (
                <div className="flex items-start gap-1.5 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  <span>{aiError}</span>
                </div>
              )}

              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={handleSaveAIConfig}
                disabled={aiProviders.length > 0 && !aiSelectedId}
                className={cn(
                  'flex w-full items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-medium text-white shadow-sm transition-smooth',
                  aiProviders.length > 0 && !aiSelectedId
                    ? 'cursor-not-allowed bg-text-tertiary'
                    : 'bg-primary hover:bg-primary-hover'
                )}
              >
                {aiSaved ? <Check size={15} /> : <Save size={15} />}
                {aiSaved ? t('settings_aiVision_saved') : t('settings_aiVision_save')}
              </motion.button>
            </div>
          </Section>

          {!aiOnly && <>
          {/* AI 能力说明 */}
          <Section title={t('settings_aiCapabilities')} desc={t('settings_aiCapabilities_desc')}>
            <div className="space-y-2">
              <CapabilityRow icon={<Zap size={16} />} title={t('ai_segment')} status="coming" />
              <CapabilityRow icon={<Cpu size={16} />} title={t('ai_recognize')} status="enabled" />
              <CapabilityRow icon={<ScrollText size={16} />} title={t('ai_receipt')} status="coming" />
            </div>
            <p className="mt-3 flex items-start gap-1.5 text-xs text-text-tertiary/80">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              {t('ai_coming')}
            </p>
          </Section>

          {/* 手机扫码传图说明 */}
          <Section title={t('settings_qrUploadGuide')} desc={t('settings_qrUploadGuide_desc')}>
            <ol className="list-decimal space-y-2 pl-4 text-xs leading-relaxed text-text-secondary">
              <li>进入「电子材料库」或物品表单的图片字段，点击「手机扫码传图」。</li>
              <li>确保手机与电脑连接同一 Wi-Fi。</li>
              <li>用微信/浏览器扫描二维码，手机上会打开临时上传页。</li>
              <li>拍照或从相册选择照片，上传成功后图片会自动填入当前表单。</li>
              <li>二维码一次性有效，上传成功后自动失效；可点击刷新重新生成。</li>
            </ol>
            <p className="mt-3 text-xs text-text-tertiary">提示：若扫描后打不开，请检查电脑防火墙是否放行应用，或尝试切换网络。</p>
          </Section>

          {/* 更新日志 / 新功能 */}
          <Section title={t('settings_whatsNew')} desc={t('settings_whatsNew_desc')}>
            <ReleaseNotes />
          </Section>

          </>}
        </div>
      </main>
    </div>
  )
}

function ReleaseNotes() {
  const [openIndex, setOpenIndex] = useState(0)
  return (
    <div className="space-y-2">
      {RELEASE_NOTES.map((note, idx) => {
        const open = openIndex === idx
        return (
          <div key={note.version} className="rounded-xl border border-border bg-bg overflow-hidden">
            <button
              onClick={() => setOpenIndex(open ? -1 : idx)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-left"
            >
              <span className="flex items-center gap-2 text-sm font-medium text-text-primary">
                <span className="rounded-md bg-primary-soft px-1.5 py-0.5 text-xs text-primary">{note.version}</span>
                <span className="text-xs text-text-tertiary">{note.date}</span>
              </span>
              {open ? <ChevronUp size={14} className="text-text-tertiary" /> : <ChevronDown size={14} className="text-text-tertiary" />}
            </button>
            {open && (
              <ul className="space-y-1.5 px-3.5 pb-3 text-xs leading-relaxed text-text-secondary">
                {(note.items || note.features || []).map((item, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-primary" />
                    {item}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      })}
    </div>
  )
}

function CapabilityRow({ icon, title, status }) {
  return (
    <div className="flex items-center justify-between rounded-xl bg-bg px-3.5 py-2.5 text-sm">
      <span className="flex items-center gap-2 text-text-secondary">
        <span className="text-primary">{icon}</span>
        {title}
      </span>
      <span className="rounded-full bg-surface px-2 py-0.5 text-[10px] text-text-tertiary">
        {status === 'coming' ? '后续接入' : '已启用'}
      </span>
    </div>
  )
}

function Section({ title, desc, children }) {
  return (
    <section className="rounded-2xl border border-border bg-surface/60 p-4 shadow-card">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-text-primary">
        <span className="h-3.5 w-px shrink-0 bg-primary/60" />
        {title}
      </h2>
      {desc && <p className="mb-3 text-xs leading-relaxed text-text-tertiary">{desc}</p>}
      <div className="border-t border-border pt-3">{children}</div>
    </section>
  )
}

function SelectChip({ active, onClick, children }) {
  return (
    <motion.button
      whileTap={{ scale: 0.96 }}
      onClick={onClick}
      className={cn(
        'rounded-xl border px-4 py-2 text-sm font-medium transition-smooth',
        active
          ? 'border-primary bg-primary-soft text-primary'
          : 'border-border bg-surface text-text-secondary hover:bg-surface-hover'
      )}
    >
      {children}
    </motion.button>
  )
}

function ManageRow({ icon, title, desc, onClick }) {
  return (
    <motion.button
      whileTap={{ scale: 0.99 }}
      onClick={onClick}
      className="group flex w-full items-center gap-3 rounded-xl border border-border px-4 py-3 text-left transition-smooth hover:bg-surface-hover"
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary-soft text-primary">{icon}</span>
      <span className="flex-1">
        <span className="block text-sm font-medium text-text-secondary">{title}</span>
        <span className="block text-xs text-text-tertiary">{desc}</span>
      </span>
      <ChevronRight size={16} className="text-text-tertiary transition-transform group-hover:translate-x-0.5" />
    </motion.button>
  )
}

function DataBtn({ icon, onClick, children }) {
  return (
    <motion.button
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3.5 py-2 text-sm font-medium text-text-secondary transition-smooth hover:bg-surface-hover"
    >
      <span className="text-primary">{icon}</span>
      {children}
    </motion.button>
  )
}
