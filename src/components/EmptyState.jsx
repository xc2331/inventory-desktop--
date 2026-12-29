import { Plus, Search, PackageOpen, Box } from 'lucide-react'
import { motion } from 'framer-motion'

/**
 * 空状态：图标 + 标题 + 说明 + 可选操作
 *
 * 两种调用方式：
 *  1. Explicit: <EmptyState icon={...} title={...} subtitle={...} action={...} />
 *  2. Legacy: <EmptyState onAdd={...} hasFilter={...} t={t} />
 */
export default function EmptyState({ icon, title, subtitle, action, className, onAdd, hasFilter, t }) {
  if (onAdd !== undefined) {
    return <EmptyStateLegacy onAdd={onAdd} hasFilter={hasFilter} className={className} t={t} />
  }

  const Icon = icon || Box
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      className={cn('flex flex-1 flex-col items-center justify-center gap-3 px-6 py-14 text-center', className)}
    >
      <div className="flex h-14 w-14 items-center justify-center rounded-lg border border-border bg-surface text-text-tertiary shadow-xs">
        <Icon size={26} />
      </div>

      <div className="max-w-md space-y-1">
        <h3 className="text-base font-semibold text-text-primary">{title}</h3>
        {subtitle && <p className="text-sm leading-relaxed text-text-tertiary">{subtitle}</p>}
      </div>
      {action && <div className="mt-1">{action}</div>}
    </motion.div>
  )
}

function EmptyStateLegacy({ onAdd, hasFilter, className, t }) {
  const Icon = hasFilter ? Search : PackageOpen
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      className={cn('flex flex-1 flex-col items-center justify-center gap-3 px-6 py-14 text-center', className)}
    >
      <div className="flex h-14 w-14 items-center justify-center rounded-lg border border-border bg-surface text-text-tertiary shadow-xs">
        <Icon size={26} />
      </div>

      <div className="max-w-md space-y-1">
        <h3 className="text-base font-semibold text-text-primary">
          {hasFilter ? t('empty_noMatch') : t('empty_noItems')}
        </h3>
        <p className="text-sm leading-relaxed text-text-tertiary">
          {hasFilter ? t('empty_tryFilter') : t('empty_addFirst')}
        </p>
      </div>
      {!hasFilter && (
        <button type="button" onClick={onAdd} className="btn btn-primary mt-1">
          <Plus size={16} strokeWidth={2.5} />
          {t('btn_add')}
        </button>
      )}
    </motion.div>
  )
}

function cn(...parts) {
  return parts.filter(Boolean).join(' ')
}
