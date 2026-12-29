import { useState, useRef, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { X, CheckSquare, Square, Trash2, FolderInput, ChevronDown, AlertTriangle, Calculator } from 'lucide-react'
import { useI18n } from '../lib/i18n'
import { categoryDisplayName } from '../lib/api'
import { getCategoryIcon } from '../lib/categoryIcons'
import { cn } from '../lib/cn'
import { EASE } from '../lib/motion'

export default function BulkEditBar({
  selectedCount,
  total,
  categories,
  lang,
  onSelectAll,
  onClear,
  onChangeCategory,
  onDelete,
  onClose,
  onBulkUpdateQuantity,
  onBulkPreview
}) {
  const { t } = useI18n()
  const [showCat, setShowCat] = useState(false)
  const [showQty, setShowQty] = useState(false)
  const [qtyOp, setQtyOp] = useState('+')
  const [qtyVal, setQtyVal] = useState('1')
  const allSelected = selectedCount > 0 && selectedCount === total
  const catBtnRef = useRef(null)
  const qtyBtnRef = useRef(null)

  const [catPos, setCatPos] = useState({ x: 0, y: 0, width: 192 })
  const [qtyPos, setQtyPos] = useState({ x: 0, y: 0, width: 288 })

  // 悬浮条贴近窗口底部，弹层一律向上展开
  useLayoutEffect(() => {
    if (!showCat) return
    const r = catBtnRef.current?.getBoundingClientRect?.()
    if (r) {
      const w = Math.max(r.width, 192)
      const vw = window.innerWidth
      const x = r.left + w > vw ? vw - w - 8 : r.left
      setCatPos({ x, y: r.top, width: w })
    }
  }, [showCat])

  useLayoutEffect(() => {
    if (!showQty) return
    const r = qtyBtnRef.current?.getBoundingClientRect?.()
    if (r) {
      const w = 288
      const vw = window.innerWidth
      const x = r.left + w > vw ? vw - w - 8 : r.left
      setQtyPos({ x, y: r.top, width: w })
    }
  }, [showQty])

  const handleQtySubmit = () => {
    const v = Math.max(0, Number(qtyVal) || 0)
    if (v <= 0 && (qtyOp === '+' || qtyOp === '-')) return
    onBulkUpdateQuantity?.({ op: qtyOp, value: v })
    setShowQty(false)
  }

  const portalRoot = typeof document !== 'undefined' ? document.body : null

  const popupStyle = (pos, open) => ({
    position: 'fixed',
    left: `${pos.x}px`,
    top: `${pos.y - 8}px`,
    width: `${pos.width}px`,
    zIndex: 9999,
    opacity: open ? 1 : 0,
    transform: open ? 'translateY(-100%)' : 'translateY(calc(-100% + 6px))',
    transition: 'opacity 0.18s ease, transform 0.18s ease',
    pointerEvents: open ? 'auto' : 'none'
  })

  // --- 分类弹层 ---
  const catDropdown = showCat && portalRoot && categories.length > 0
    ? createPortal(
        <div style={popupStyle(catPos, showCat)} className="menu">
          <div className="menu-label">{t('bulk_changeCategory')}</div>
          {categories.map((c) => {
            const CatIcon = getCategoryIcon(c)
            return (
              <button
                key={c.id}
                onClick={() => { onChangeCategory(c.key); setShowCat(false); setShowQty(false) }}
                className="menu-item"
              >
                <CatIcon size={15} className="shrink-0 text-text-tertiary" />
                <span className="truncate">{categoryDisplayName(c, lang)}</span>
              </button>
            )
          })}
        </div>,
        portalRoot
      )
    : null

  // --- 数量弹层 ---
  const qtyDropdown = showQty && portalRoot
    ? createPortal(
        <div style={popupStyle(qtyPos, showQty)} className="menu">
          <div className="menu-label">{t('bulk_changeQty')}</div>
          <div className="flex items-center gap-2 px-1.5 pb-1">
            <select
              value={qtyOp}
              onChange={(e) => setQtyOp(e.target.value)}
              className="input h-9 w-24 px-2 text-xs font-semibold"
            >
              <option value="+">{t('bulk_qtyAdd')}</option>
              <option value="-">{t('bulk_qtySub')}</option>
              <option value="=">{t('bulk_qtySet')}</option>
            </select>
            <input
              type="number"
              min="1"
              max="999"
              value={qtyVal}
              onChange={(e) => setQtyVal(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleQtySubmit()}
              className="input h-9 w-20 px-2 text-sm font-medium"
            />
            <button onClick={handleQtySubmit} className="btn btn-primary btn-sm">
              <CheckSquare size={13} />
              {t('save')}
            </button>
          </div>
        </div>,
        portalRoot
      )
    : null

  return (
    <>
      {/* 定位交给外层容器：framer-motion 的 transform 会覆盖 translate 居中类 */}
      <div className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-4">
        <motion.div
          initial={{ opacity: 0, y: 20, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.98 }}
          transition={{ duration: 0.26, ease: EASE }}
          className="pointer-events-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface/95 p-3 shadow-float backdrop-blur"
        >
          <div className="flex items-center gap-1.5">
            <button onClick={onClose} title={t('close')} aria-label={t('close')} className="btn btn-ghost btn-icon btn-sm">
              <X size={16} />
            </button>
            <span className="px-1 text-sm font-semibold text-text-primary">
              {t('bulk_selected', { n: selectedCount })}
            </span>
            <span className="mx-0.5 h-4 w-px bg-border" />
            <button onClick={onSelectAll} className="btn btn-ghost btn-sm">
              {allSelected ? <CheckSquare size={15} /> : <Square size={15} />}
              {t('bulk_selectAll')}
            </button>
            <button onClick={onClear} className="btn btn-ghost btn-sm">
              {t('bulk_clear')}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              ref={catBtnRef}
              onClick={() => { setShowCat((v) => !v); setShowQty(false) }}
              className={cn('btn btn-secondary btn-sm', showCat && '!border-primary !text-primary')}
            >
              <FolderInput size={15} />
              {t('bulk_changeCategory')}
              <ChevronDown size={13} className={cn('transition-transform', showCat && 'rotate-180')} />
            </button>

            <button
              ref={qtyBtnRef}
              onClick={() => { setShowQty((v) => !v); setShowCat(false) }}
              className={cn('btn btn-secondary btn-sm', showQty && '!border-primary !text-primary')}
              title={t('bulk_changeQty')}
            >
              <Calculator size={15} />
              {t('bulk_changeQty')}
              <ChevronDown size={13} className={cn('transition-transform', showQty && 'rotate-180')} />
            </button>

            {onBulkPreview && (
              <button onClick={onBulkPreview} className="btn btn-secondary btn-sm !text-warn">
                <AlertTriangle size={15} />
                {t('bulk_preview')}
              </button>
            )}

            <button onClick={onDelete} className="btn btn-danger btn-sm">
              <Trash2 size={15} />
              {t('bulk_delete')}
            </button>
          </div>
        </motion.div>
      </div>

      {catDropdown}
      {qtyDropdown}
    </>
  )
}
