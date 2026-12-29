import { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  LayoutGrid,
  MapPin,
  Settings,
  ChevronRight,
  ChevronDown,
  AlertTriangle,
  Folder,
  BarChart3,
  HelpCircle,
  CalendarClock,
  Image,
  Activity,
  PanelLeftClose,
  PanelLeftOpen
} from 'lucide-react'
import { useI18n } from '../lib/i18n'
import { categoryDisplayName, buildLocationTree } from '../lib/api'
import { getCategoryIcon } from '../lib/categoryIcons'
import { cn } from '../lib/cn'
import { EASE } from '../lib/motion'

import logo from '../../build/logo.svg'

function Logo({ size = 24 }) {
  return <img src={logo} width={size} height={size} className="shrink-0" alt="" draggable={false} />
}

export default function Sidebar({
  collapsed,
  onToggleCollapsed,
  onBeforeNavigate,
  activeCategory,
  onSelectCategory,
  activeLocation,
  onSelectLocation,
  counts,
  categories,
  locations,
  locationCounts,
  lang,
  onOpenSettings,
  onOpenStatistics,
  onOpenHelp,
  onOpenMaterials,
  onOpenLocationMap,
  onOpenLifeLog,
  activeView,
  showExpired = false,
  onToggleExpired,
  onOpenExpiryAlerts,
  onClearLocation
}) {
  const { t } = useI18n()
  const totalCount = Object.values(counts).reduce((a, b) => a + b, 0)
  const locTree = buildLocationTree(locations)
  const [catOpen, setCatOpen] = useState(true)
  const [locOpen, setLocOpen] = useState(true)

  const isAllActive = activeView === 'items' && activeCategory === '' && activeLocation.length === 0 && !showExpired
  const guardClick = (event) => {
    const button = event.target.closest('button')
    if (!button || button.hasAttribute('data-sidebar-toggle')) return
    if (onBeforeNavigate && !onBeforeNavigate()) { event.preventDefault(); event.stopPropagation() }
  }

  // ───────────── 收起态：纯图标导轨 ─────────────
  if (collapsed) {
    return (
      <aside onClickCapture={guardClick} className="flex w-16 shrink-0 flex-col border-r border-border bg-surface">
        <div className="drag-region flex h-14 shrink-0 items-center justify-center border-b border-border">
          <button type="button" data-sidebar-toggle onClick={onToggleCollapsed} title={t('sidebar_expand')} aria-label={t('sidebar_expand')} className="no-drag flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 transition-smooth hover:bg-emerald-500/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500"><PanelLeftOpen size={18} strokeWidth={2.2} /></button>
        </div>

        <div className="flex flex-1 flex-col items-center gap-1 overflow-y-auto px-2 py-3">
          <RailButton
            active={isAllActive}
            onClick={() => onSelectCategory('')}
            icon={<LayoutGrid size={18} />}
            label={t('nav_all')}
          />
          <RailButton
            active={showExpired}
            onClick={onToggleExpired}
            icon={<AlertTriangle size={18} />}
            label={t('filter_expired')}
            tone={showExpired ? 'danger' : undefined}
          />
          <div className="my-1.5 h-px w-6 bg-border" />
          {categories.map((c) => (
            <RailButton
              key={c.id}
              active={activeCategory === c.key}
              onClick={() => onSelectCategory(activeCategory === c.key ? '' : c.key)}
              icon={<CategoryIcon category={c} />}
              label={categoryDisplayName(c, lang)}
            />
          ))}
        </div>

        <div className="flex shrink-0 flex-col items-center gap-1 border-t border-border px-2 py-2.5">
          <RailButton active={activeView === 'expiryAlerts'} onClick={onOpenExpiryAlerts} icon={<CalendarClock size={18} />} label={t('nav_expiryAlerts')} />
          <RailButton active={activeView === 'materials'} onClick={onOpenMaterials} icon={<Image size={18} />} label={t('nav_materials')} />
          <RailButton active={activeView === 'locationMap'} onClick={onOpenLocationMap} icon={<MapPin size={18} />} label={t('nav_locationMap')} />
          <RailButton active={activeView === 'statistics'} onClick={onOpenStatistics} icon={<BarChart3 size={18} />} label={t('nav_statistics')} />
          <RailButton active={activeView === 'lifelog'} onClick={onOpenLifeLog} icon={<Activity size={18} />} label={t('nav_lifelog')} />
          <RailButton active={activeView === 'settings'} onClick={onOpenSettings} icon={<Settings size={18} />} label={t('nav_settings')} />
          <RailButton active={activeView === 'help'} onClick={onOpenHelp} icon={<HelpCircle size={18} />} label={t('nav_helpShort')} />
        </div>
      </aside>
    )
  }

  // ───────────── 展开态 ─────────────
  return (
    <aside onClickCapture={guardClick} className="flex w-64 shrink-0 flex-col border-r border-border bg-surface">
      {/* 品牌区 */}
      <div className="drag-region flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <Logo size={26} />
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold leading-tight text-text-primary">{t('appTitle')}</div>
          <div className="truncate text-[11px] leading-tight text-text-tertiary">{t('appSubtitle')}</div>
        </div>
        <button type="button" data-sidebar-toggle onClick={onToggleCollapsed} title={t('sidebar_collapse')} aria-label={t('sidebar_collapse')} className="no-drag ml-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 transition-smooth hover:bg-emerald-500/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500"><PanelLeftClose size={18} strokeWidth={2.2} /></button>
      </div>

      {/* 主导航 */}
      <nav className="flex-1 overflow-y-auto px-3 py-3">
        <div className="nav-group-label">{t('nav_inventory')}</div>
        <div className="space-y-0.5">
          <button className="nav-item" data-active={isAllActive} onClick={() => onSelectCategory('')}>
            <LayoutGrid size={16} className="shrink-0" />
            <span className="truncate">{t('nav_all')}</span>
            <span className="nav-count">{totalCount}</span>
          </button>
          <button
            className="nav-item"
            data-active={showExpired}
            onClick={onToggleExpired}
            style={showExpired ? { background: 'var(--color-danger-soft)', color: 'var(--color-danger)' } : undefined}
          >
            <AlertTriangle size={16} className="shrink-0" />
            <span className="truncate">{t('filter_expired')}</span>
          </button>
        </div>

        {/* 分类（可折叠） */}
        <div className="mt-4">
          <button
            onClick={() => setCatOpen((v) => !v)}
            className="nav-group-label flex w-full items-center gap-1 transition-smooth hover:text-text-secondary"
          >
            <span>{t('nav_categories')}</span>
            <ChevronDown size={12} className={cn('transition-transform duration-200', !catOpen && '-rotate-90')} />
          </button>
          <AnimatePresence initial={false}>
            {catOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: EASE }}
                className="overflow-hidden"
              >
                <div className="space-y-0.5 pt-0.5">
                  {categories.map((c) => {
                    const active = activeCategory === c.key
                    return (
                      <button
                        key={c.id}
                        className="nav-item"
                        data-active={active}
                        onClick={() => onSelectCategory(active ? '' : c.key)}
                        title={categoryDisplayName(c, lang)}
                      >
                        <CategoryIcon category={c} size={16} />
                        <span className="truncate">{categoryDisplayName(c, lang)}</span>
                        <span className="nav-count">{counts[c.key] || 0}</span>
                      </button>
                    )
                  })}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* 位置（可折叠） */}
        <div className="mt-4">
          <button
            onClick={() => setLocOpen((v) => !v)}
            className="nav-group-label flex w-full items-center gap-1 transition-smooth hover:text-text-secondary"
          >
            <span>{t('nav_locations')}</span>
            <ChevronDown size={12} className={cn('transition-transform duration-200', !locOpen && '-rotate-90')} />
          </button>
          <AnimatePresence initial={false}>
            {locOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: EASE }}
                className="overflow-hidden"
              >
                <div className="pt-0.5">
                  {activeLocation && activeLocation.length > 0 && (
                    <button
                      onClick={onClearLocation}
                      className="mb-1 flex w-full items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-xs font-medium text-primary transition-smooth hover:bg-primary-soft"
                    >
                      <ChevronRight size={13} className="rotate-180" />
                      {t('nav_back_all')}
                    </button>
                  )}
                  {locTree.length === 0 ? (
                    <div className="px-2.5 py-2 text-xs text-text-tertiary">{t('loc_empty')}</div>
                  ) : (
                    locTree.map((node) => (
                      <LocationNode
                        key={node.id}
                        node={node}
                        depth={0}
                        parentPath={[]}
                        activeLocation={activeLocation}
                        onSelectLocation={onSelectLocation}
                        locationCounts={locationCounts}
                      />
                    ))
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </nav>

      {/* 工具区 */}
      <div className="shrink-0 border-t border-border p-3">
        <div className="nav-group-label !pt-0">{t('nav_tools')}</div>
        <div className="space-y-0.5">
          <ToolNav active={activeView === 'expiryAlerts'} onClick={onOpenExpiryAlerts} icon={<CalendarClock size={16} />} label={t('nav_expiryAlerts')} />
          <ToolNav active={activeView === 'materials'} onClick={onOpenMaterials} icon={<Image size={16} />} label={t('nav_materials')} />
          <ToolNav active={activeView === 'locationMap'} onClick={onOpenLocationMap} icon={<MapPin size={16} />} label={t('nav_locationMap')} />
          <ToolNav active={activeView === 'statistics'} onClick={onOpenStatistics} icon={<BarChart3 size={16} />} label={t('nav_statistics')} />
          <ToolNav active={activeView === 'lifelog'} onClick={onOpenLifeLog} icon={<Activity size={16} />} label={t('nav_lifelog')} />
          <ToolNav active={activeView === 'settings'} onClick={onOpenSettings} icon={<Settings size={16} />} label={t('nav_settings')} />
          <ToolNav active={activeView === 'help'} onClick={onOpenHelp} icon={<HelpCircle size={16} />} label={t('nav_helpShort')} />
        </div>
        <div className="mt-2 px-2.5 text-[11px] leading-relaxed text-text-tertiary">{t('sidebar_localBackup')}</div>
      </div>
    </aside>
  )
}

function ToolNav({ active, onClick, icon, label }) {
  return (
    <button className="nav-item" data-active={active} onClick={onClick}>
      <span className="shrink-0">{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  )
}

function RailButton({ active, onClick, icon, label, tone }) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        'flex h-9 w-9 shrink-0 items-center justify-center rounded-sm transition-smooth',
        active
          ? tone === 'danger'
            ? 'bg-danger-soft text-danger'
            : 'bg-primary-soft text-primary'
          : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
      )}
    >
      {icon}
    </button>
  )
}

function CategoryIcon({ category, size = 18 }) {
  const Icon = getCategoryIcon(category)
  return <Icon size={size} strokeWidth={2} className="shrink-0" />
}

function LocationNode({ node, depth, parentPath, activeLocation, onSelectLocation, locationCounts }) {
  const [open, setOpen] = useState(depth < 1)
  const hasChildren = node.children && node.children.length > 0

  const path = [...parentPath, node.name]
  const pathKey = path.join(' > ')

  const activeKey = activeLocation.join(' > ')
  const isOnActivePath = activeKey.startsWith(pathKey)
  const isActive = isOnActivePath && activeLocation.length >= path.length
  const isSelected = activeLocation.length === path.length && isActive
  const count = locationCounts[pathKey] || 0

  useEffect(() => {
    if (isActive && hasChildren) setOpen(true)
  }, [isActive, hasChildren])

  return (
    <div>
      <div
        className="group flex w-full items-center gap-1 rounded-sm pr-1.5 transition-smooth hover:bg-surface-hover"
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
      >
        {hasChildren ? (
          <button
            onClick={(e) => {
              e.stopPropagation()
              setOpen((o) => !o)
            }}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-xs text-text-tertiary transition-smooth hover:bg-surface-active hover:text-text-secondary"
            aria-label={open ? 'collapse' : 'expand'}
          >
            <ChevronRight size={13} className={cn('transition-transform duration-200', open && 'rotate-90')} />
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        )}
        <button
          onClick={() => onSelectLocation(isSelected ? [] : path)}
          title={pathKey}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-sm',
            isSelected ? 'font-medium text-primary' : 'text-text-secondary'
          )}
        >
          <Folder size={14} className={cn('shrink-0', isSelected ? 'text-primary' : 'text-text-tertiary')} />
          <span className="truncate">{node.name}</span>
        </button>
        <span className="nav-count !ml-0 shrink-0">{count}</span>
      </div>
      <AnimatePresence initial={false}>
        {hasChildren && open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: EASE }}
            className="overflow-hidden"
          >
            {node.children.map((c) => (
              <LocationNode
                key={c.id}
                node={c}
                depth={depth + 1}
                parentPath={path}
                activeLocation={activeLocation}
                onSelectLocation={onSelectLocation}
                locationCounts={locationCounts}
              />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
