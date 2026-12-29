import { ToolbarContent } from './WorkspaceFrame'
import { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../lib/i18n'
import { categoryDisplayName } from '../lib/api'
import { cn } from '../lib/cn'
import {
  Search,
  Plus,
  Download,
  Upload,
  FileJson,
  FileSpreadsheet,
  CheckSquare,
  Square,
  Package,
  MapPin,
  X,
  AlertTriangle,
  CalendarClock,
  Bell,
  BellOff,
  MoreHorizontal
} from 'lucide-react'
import { getCategoryIcon } from '../lib/categoryIcons'

/**
 * 顶栏：左（当前视图）｜中（搜索）｜右（批量 / 更多 / 添加 / 窗口控制）
 * 次要操作全部收进「更多」菜单，主操作只留「添加物品」。
 */
export default function TopBar({
  keyword,
  onKeywordChange,
  onAdd,
  onImport,
  onExportJSON,
  onExportCSV,
  onExportSelected,
  onExportReport,
  activeCategory,
  activeLocation,
  categories,
  lang,
  bulkMode,
  onToggleBulk,
  total,
  lowStock,
  expiringSoon,
  density = 'medium',
  onDensityChange,
  notifOn,
  onToggleNotif
}) {
  const { t } = useI18n()
  const [moreOpen, setMoreOpen] = useState(false)
  const [focused, setFocused] = useState(false)
  const [history, setHistory] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('searchHistory') || '[]')
    } catch {
      return []
    }
  })
  const inputRef = useRef(null)
  const moreBtnRef = useRef(null)
  const moreMenuRef = useRef(null)
  const [historyPos, setHistoryPos] = useState({ left: 0, top: 0, width: 280 })
  const [morePos, setMorePos] = useState({ left: 0, top: 0 })

  // 搜索历史下拉位置（portal 到 body，需要 fixed 坐标）
  useEffect(() => {
    if (focused && !keyword && history.length > 0 && inputRef.current) {
      const r = inputRef.current.getBoundingClientRect()
      setHistoryPos({ left: r.left, top: r.bottom + 6, width: r.width })
    }
  }, [focused, keyword, history])

  useEffect(() => {
    localStorage.setItem('searchHistory', JSON.stringify(history))
  }, [history])

  const addToHistory = (kw) => {
    const trimmed = kw.trim()
    if (!trimmed) return
    const deduped = history.filter((h) => h !== trimmed)
    setHistory([trimmed, ...deduped].slice(0, 5))
  }

  const cat = categories.find((c) => c.key === activeCategory)

  // 「更多」菜单：点击外部 / Esc 关闭
  const closeMore = useCallback(() => setMoreOpen(false), [])
  useEffect(() => {
    if (!moreOpen) return
    const onDown = (e) => {
      if (moreBtnRef.current?.contains(e.target)) return
      if (moreMenuRef.current?.contains(e.target)) return
      closeMore()
    }
    const onKey = (e) => {
      if (e.key === 'Escape') closeMore()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [moreOpen, closeMore])

  const openMore = () => {
    if (moreOpen) {
      setMoreOpen(false)
      return
    }
    const r = moreBtnRef.current?.getBoundingClientRect()
    if (r) {
      const width = 264
      setMorePos({ left: Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)), top: r.bottom + 6 })
    }
    setMoreOpen(true)
  }

  const titleContent = () => {
    if (activeLocation && activeLocation.length > 0) {
      return (
        <>
          <MapPin size={16} className="shrink-0 text-primary" />
          <span className="truncate">{activeLocation.join(' › ')}</span>
        </>
      )
    }
    if (cat) {
      const CatIcon = getCategoryIcon(cat)
      return (
        <>
          <CatIcon size={16} className="shrink-0 text-primary" />
          <span className="truncate">{categoryDisplayName(cat, lang)}</span>
        </>
      )
    }
    return (
      <>
        <Package size={16} className="shrink-0 text-primary" />
        <span className="truncate">{t('nav_all')}</span>
      </>
    )
  }

  const matchTone = total > 0 ? 'text-text-tertiary' : 'text-danger'

  return (
    <ToolbarContent title={titleContent()}>
      <div className="hidden shrink-0 items-center gap-2.5 lg:flex">
        <span className="hidden shrink-0 text-xs tabular-nums text-text-tertiary lg:inline">
          {total} {t('stat_items')}
        </span>
        {lowStock > 0 && (
          <span className="badge badge-danger hidden shrink-0 xl:inline-flex" title={t('stat_lowStock')}>
            <AlertTriangle size={11} />
            {t('stat_lowStock')} {lowStock}
          </span>
        )}
        {expiringSoon > 0 && (
          <span className="badge badge-warn hidden shrink-0 xl:inline-flex" title={t('stat_expiringSoon')}>
            <CalendarClock size={11} />
            {t('stat_expiringSoon')} {expiringSoon}
          </span>
        )}
      </div>

      {/* 中部：搜索 */}
      <div className="no-drag relative mx-auto flex w-full max-w-lg min-w-0 flex-1">
        <Search
          size={15}
          className={cn(
            'pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 transition-colors duration-200',
            focused ? 'text-primary' : 'text-text-tertiary'
          )}
        />
        <input
          ref={inputRef}
          id="search-input"
          type="text"
          value={keyword}
          onChange={(e) => onKeywordChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              if (keyword) addToHistory(keyword)
              onKeywordChange('')
            }
          }}
          placeholder={t('search_placeholder')}
          className="h-9 w-full rounded-sm border border-border bg-surface pl-9 pr-20 text-sm text-text-primary outline-none transition-all duration-200 placeholder:text-text-tertiary hover:border-border-strong focus:border-primary focus:shadow-glow"
        />
        {keyword ? (
          <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1.5">
            <span className={cn('text-[11px] font-medium tabular-nums', matchTone)}>{total}</span>
            <button
              type="button"
              onMouseDown={(e) => {
                // 防止 onBlur 先于 onClick 触发导致按钮被卸载
                e.preventDefault()
              }}
              onClick={() => {
                if (keyword) addToHistory(keyword)
                onKeywordChange('')
                inputRef.current?.focus()
              }}
              className="flex h-5 w-5 items-center justify-center rounded-full text-text-tertiary transition-smooth hover:bg-surface-hover hover:text-text-primary"
              title={t('search_clear')}
              aria-label={t('search_clear')}
            >
              <X size={13} strokeWidth={2.5} />
            </button>
          </div>
        ) : (
          <span className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 items-center gap-1 sm:flex">
            <kbd className="kbd">Ctrl</kbd>
            <kbd className="kbd">K</kbd>
          </span>
        )}

        {/* 搜索历史下拉：仅当输入聚焦且关键词为空时显示 */}
        {focused && !keyword && history.length > 0 && createPortal(
          <div
            className="menu fixed z-[9999]"
            style={{ left: historyPos.left, top: historyPos.top, width: historyPos.width }}
          >
            <div className="menu-label">{t('search_history')}</div>
            {history.map((h, i) => (
              <button
                key={i}
                onMouseDown={(e) => {
                  e.preventDefault()
                  onKeywordChange(h)
                  setFocused(true)
                }}
                className="menu-item"
              >
                <Search size={13} className="shrink-0 text-text-tertiary" />
                <span className="truncate">{h}</span>
              </button>
            ))}
          </div>,
          document.body
        )}
      </div>

      {/* 右侧：主操作 */}
      <div className="no-drag flex shrink-0 items-center gap-1.5">
        <button
          onClick={onToggleBulk}
          title={t('bulk_select')}
          className={cn('btn btn-sm', bulkMode ? 'btn-soft' : 'btn-ghost')}
        >
          {bulkMode ? <CheckSquare size={15} /> : <Square size={15} />}
          <span className="hidden md:inline">{t('bulk_select')}</span>
        </button>

        <button
          ref={moreBtnRef}
          onClick={openMore}
          title={t('nav_more')}
          aria-label={t('nav_more')}
          aria-expanded={moreOpen}
          className={cn('btn btn-icon btn-sm', moreOpen ? 'btn-soft' : 'btn-ghost')}
        >
          <MoreHorizontal size={17} />
        </button>

        <button onClick={onAdd} className="btn btn-primary btn-sm">
          <Plus size={16} strokeWidth={2.5} />
          <span className="hidden sm:inline">{t('btn_add')}</span>
        </button>
      </div>


      {/* 「更多」菜单 */}
      {moreOpen && createPortal(
        <div
          ref={moreMenuRef}
          className="menu fixed z-[9999] w-64"
          style={{ left: morePos.left, top: morePos.top }}
        >
          <div className="menu-label">{t('topbar_importExport')}</div>
          <button className="menu-item" onClick={() => { closeMore(); onImport() }}>
            <Upload size={15} className="shrink-0 text-text-tertiary" />
            {t('btn_import')} JSON
          </button>
          <button className="menu-item" onClick={() => { closeMore(); onExportJSON() }}>
            <FileJson size={15} className="shrink-0 text-text-tertiary" />
            {t('export_json')}
          </button>
          <button className="menu-item" onClick={() => { closeMore(); onExportCSV() }}>
            <FileSpreadsheet size={15} className="shrink-0 text-text-tertiary" />
            {t('export_csv')}
          </button>
          <button className="menu-item" onClick={() => { closeMore(); onExportSelected() }}>
            <Download size={15} className="shrink-0 text-text-tertiary" />
            {t('export_selected')}
          </button>
          <button className="menu-item" onClick={() => { closeMore(); onExportReport() }}>
            <AlertTriangle size={15} className="shrink-0 text-warn" />
            {t('export_report')}
          </button>

          <div className="menu-sep" />
          <div className="menu-label">{t('density_toggle')}</div>
          <div className="px-2 pb-1.5 pt-0.5">
            <div className="segmented w-full" role="group" aria-label={t('density_toggle')}>
              {[
                { key: 'compact', label: t('density_compact') },
                { key: 'medium', label: t('density_medium') },
                { key: 'relaxed', label: t('density_relaxed') }
              ].map((d) => (
                <button
                  key={d.key}
                  onClick={() => onDensityChange(d.key)}
                  data-active={density === d.key}
                  aria-pressed={density === d.key}
                  className="segmented-item flex-1"
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>

          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={() => { onToggleNotif(); closeMore() }}
            title={notifOn ? t('notify_enabled') : t('notify_disabled')}
          >
            {notifOn ? (
              <Bell size={15} className="shrink-0 text-primary" />
            ) : (
              <BellOff size={15} className="shrink-0 text-text-tertiary" />
            )}
            <span className="flex-1">{t('notify_expiryTitle')}</span>
            <span className={cn('badge', notifOn ? 'badge-primary' : '')}>
              {notifOn ? t('notify_enabled') : t('notify_disabled')}
            </span>
          </button>
        </div>,
        document.body
      )}
    </ToolbarContent>
  )
}
