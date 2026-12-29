import { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { Pencil, Trash2, Minus, Plus, MapPin, AlertTriangle, CalendarClock, Check, Image as ImageIcon, GripVertical, Copy } from 'lucide-react'
import { useI18n } from '../lib/i18n'
import { categoryDisplayName } from '../lib/api'
import { getCategoryIcon } from '../lib/categoryIcons'
import { expiryStatus } from '../lib/utils'
import { cn } from '../lib/cn'
import { readPhoto } from '../lib/imageStore'
import SearchHighlight from './SearchHighlight'
import { EASE, EASE_SPRING, cardHover } from '../lib/motion'

function normalizePhotoUrl(photo) {
  if (!photo) return ''
  const trimmed = photo.trim()
  if (!trimmed) return ''
  if (/^(data:|https?:|file:)/i.test(trimmed)) return trimmed
  // 相对路径：交给 Electron 后端转成真实的 file:// 绝对路径
  if (window && window.lingguang && window.lingguang.photo && window.lingguang.photo.url) {
    return window.lingguang.photo.url(trimmed) || ''
  }
  return trimmed
}

export default function ItemCard({
  item,
  categories,
  lang,
  onAdjust,
  onEdit,
  onDelete,
  onDoubleClick,
  onAddToCart,
  onCopyItemNo,
  onOpenInMap,
  selected,
  onToggleSelect,
  bulkMode,
  keyword,
  index = 0,
  onSort,
  gridRef
}) {
  const { t } = useI18n()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const cardRef = useRef(null)
  const cat = categories.find((c) => c.key === item.category)
  const expiry = expiryStatus(item.expiry_date)
  const lowStock = item.min_quantity > 0 && item.quantity <= item.min_quantity
  const isExpired = expiry && expiry.tone === 'expired'
  const isExpiringSoon = expiry && expiry.tone === 'soon'
  const [imgErr, setImgErr] = useState(false)
  const [fallbackUrl, setFallbackUrl] = useState('')

  const photoUrl = normalizePhotoUrl(item.photo)
  const displayUrl = fallbackUrl || photoUrl

  // 兜底：如果同步拼接的 file:// URL 加载失败，尝试通过 IPC 读取 base64
  useEffect(() => {
    if (!imgErr || !item.photo) return
    if (/^(data:|https?:|file:)/i.test(item.photo)) return
    let cancelled = false
    readPhoto(item.photo).then((data) => {
      if (!cancelled) {
        setFallbackUrl(data)
        setImgErr(false)
      }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [imgErr, item.photo])

  const canDrag = !bulkMode

  // ---- 数量步进器长按连击 ----
  const holdTimerRef = useRef(null)
  const repeatTimerRef = useRef(null)
  const holdFiredRef = useRef(false)

  const stopStepperHold = useCallback(() => {
    clearTimeout(holdTimerRef.current)
    clearInterval(repeatTimerRef.current)
    holdTimerRef.current = null
    repeatTimerRef.current = null
  }, [])
  useEffect(() => stopStepperHold, [stopStepperHold])

  const bindStepper = useCallback((delta) => ({
    onPointerDown: (e) => {
      if (e.button !== 0) return
      e.stopPropagation()
      e.currentTarget.setPointerCapture?.(e.pointerId)
      holdFiredRef.current = false
      stopStepperHold()
      holdTimerRef.current = setTimeout(() => {
        holdFiredRef.current = true
        onAdjust(item.id, delta)
        repeatTimerRef.current = setInterval(() => onAdjust(item.id, delta), 120)
      }, 300)
    },
    onPointerUp: (e) => {
      e.stopPropagation()
      if (!holdFiredRef.current && holdTimerRef.current) onAdjust(item.id, delta)
      stopStepperHold()
    },
    onPointerLeave: stopStepperHold,
    onPointerCancel: stopStepperHold
  }), [item.id, onAdjust, stopStepperHold])

  // ---- 纯原生 pointer event 拖拽（见下方注释）----
  const dragCleanupRef = useRef(null)
  useEffect(() => () => { dragCleanupRef.current?.() }, [])

  // 键盘可达的拖拽等价操作：聚焦把手后按方向键与相邻卡片交换位置
  const handleGripKeyDown = useCallback((e) => {
    const key = e.key
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return
    const card = cardRef.current
    const grid = gridRef?.current
    if (!card || !grid || !onSort) return
    e.preventDefault()
    e.stopPropagation()

    const cards = Array.from(grid.children).filter(
      (c) => c.hasAttribute && c.hasAttribute('data-item-id')
    )
    const curIdx = cards.indexOf(card)
    if (curIdx < 0) return

    let step = 0
    if (key === 'ArrowLeft') step = -1
    else if (key === 'ArrowRight') step = 1
    else {
      let cols = 1
      try {
        cols = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length || 1
      } catch { /* ignore */ }
      step = key === 'ArrowUp' ? -cols : cols
    }
    const targetIdx = curIdx + step
    if (targetIdx < 0 || targetIdx >= cards.length || targetIdx === curIdx) return
    onSort(item.id, targetIdx)
  }, [item.id, onSort, gridRef])

  const handleGripPointerDown = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()

    const card = cardRef.current
    if (!card || !gridRef?.current) return

    const cardRect = card.getBoundingClientRect()
    const offset = {
      x: e.clientX - cardRect.left,
      y: e.clientY - cardRect.top
    }

    // 克隆卡片为 ghost
    const ghost = card.cloneNode(true)
    ghost.id = 'drag-ghost'
    ghost.style.cssText = `
      position: fixed;
      top: ${cardRect.top}px;
      left: ${cardRect.left}px;
      width: ${cardRect.width}px;
      height: ${cardRect.height}px;
      z-index: 99999;
      opacity: 0.9;
      pointer-events: none;
      transform: scale(1.03);
      box-shadow: 0 20px 40px -12px rgba(15,23,42,0.28), 0 8px 16px -6px rgba(15,23,42,0.18);
      border-radius: 16px;
    `
    ghost.onPointerDown = null
    ghost.onclick = null
    document.body.appendChild(ghost)

    // 隐藏原卡片
    card.style.visibility = 'hidden'

    let didMove = false
    const startX = e.clientX
    const startY = e.clientY
    let lastPos = { x: cardRect.left, y: cardRect.top }
    let highlightTarget = null

    const setHighlight = (el) => {
      if (highlightTarget === el) return
      highlightTarget?.classList.remove('drag-target')
      highlightTarget = el
      if (el) el.classList.add('drag-target')
    }

    // 在网格卡片中查找与 (cx, cy) 中心最近的其它卡片
    const findNearestIndex = (cx, cy, skipId) => {
      const grid = gridRef.current
      if (!grid) return { nearestIdx: -1, nearestEl: null }
      const children = Array.from(grid.children).filter(
        (c) => c.hasAttribute && c.hasAttribute('data-item-id')
      )
      let nearestIdx = -1
      let nearestEl = null
      let nearestD2 = Infinity
      for (let i = 0; i < children.length; i++) {
        const child = children[i]
        if (child.dataset.itemId === skipId) continue
        const rect = child.getBoundingClientRect()
        const ccx = rect.left + rect.width / 2
        const ccy = rect.top + rect.height / 2
        const d2 = (cx - ccx) ** 2 + (cy - ccy) ** 2
        if (d2 < nearestD2) {
          nearestD2 = d2
          nearestIdx = i
          nearestEl = child
        }
      }
      return { nearestIdx, nearestEl }
    }

    // 统一清理
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onEsc)
      setHighlight(null)
      ghost.remove()
      if (card.isConnected) card.style.visibility = 'visible'
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null
    }
    dragCleanupRef.current = cleanup

    const onMove = (ev) => {
      didMove = true
      const left = ev.clientX - offset.x
      const top = ev.clientY - offset.y
      lastPos = { x: left, y: top }
      ghost.style.left = `${left}px`
      ghost.style.top = `${top}px`
      const cx = left + cardRect.width / 2
      const cy = top + cardRect.height / 2
      const { nearestEl } = findNearestIndex(cx, cy, item.id)
      setHighlight(nearestEl)
    }

    const onCancel = () => cleanup()

    const onEsc = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        didMove = false
        cleanup()
      }
    }

    const onUp = () => {
      const dragCX = lastPos.x + cardRect.width / 2
      const dragCY = lastPos.y + cardRect.height / 2
      const endX = lastPos.x + offset.x
      const endY = lastPos.y + offset.y
      const dist = Math.hypot(endX - startX, endY - startY)
      cleanup()

      if (!didMove) return
      if (dist < 30 || !onSort) return

      const { nearestIdx } = findNearestIndex(dragCX, dragCY, item.id)
      if (nearestIdx >= 0) {
        onSort(item.id, nearestIdx)
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onEsc, true)
  }

  // 右键菜单关闭
  useEffect(() => {
    if (!menuOpen) return
    const handler = (e) => {
      if (e.key === 'Escape') { setMenuOpen(false); return }
      if (e.type === 'mousedown' && e.button !== 0) return
      if (!menuRef.current?.contains(e.target)) setMenuOpen(false)
    }
    window.addEventListener('mousedown', handler)
    window.addEventListener('keydown', handler)
    return () => { window.removeEventListener('mousedown', handler); window.removeEventListener('keydown', handler) }
  }, [menuOpen])

  const locationText = [item.room, item.position, item.location]
    .filter((x, i, a) => x && a.indexOf(x) === i)
    .join(' · ')

  // 多图支持（photo 字段可能以 \n 存多张路径）：封面取第一张，其余计数徽章
  const photoList = (item.photo || '').split('\n').map((p) => p.trim()).filter(Boolean)
  const photoCount = photoList.length

  const hasPhoto = displayUrl && !imgErr
  const CategoryIcon = getCategoryIcon(cat)

  useEffect(() => { setImgErr(false); setFallbackUrl('') }, [photoUrl])

  const handleCardClick = () => {
    if (bulkMode) onToggleSelect(item.id)
  }

  const handleContextMenu = (e) => {
    e.preventDefault()
    setMenuOpen({ x: e.clientX, y: e.clientY })
  }

  const handleMenuAction = (action) => {
    setMenuOpen(false)
    switch (action) {
      case 'edit':   if (onEdit)   onEdit(item); break
      case 'add':    if (onAdjust) onAdjust(item.id, 1); break
      case 'sub':    if (onAdjust) onAdjust(item.id, -1); break
      case 'copy':   onCopyItemNo?.(item.item_no); break
      case 'delete': if (onDelete) onDelete(item); break
    }
  }

  const handleDoubleClick = () => {
    if (hasPhoto && onDoubleClick) onDoubleClick(displayUrl || photoUrl, item.name)
  }

  const hoverVariant = { ...cardHover, scale: 1.012, y: -3 }

  return (
    <motion.div
      ref={cardRef}
      initial={false}
      animate={{ opacity: 1, y: 0 }}
      whileHover={menuOpen ? undefined : hoverVariant}
      whileTap={{ scale: 0.99 }}
      focusable
      tabIndex={0}
      transition={{ duration: 0.18, ease: EASE }}
      onClick={handleCardClick}
      onContextMenu={handleContextMenu}
      onDoubleClick={handleDoubleClick}
      className={cn(
        'card card-hover group relative flex h-full flex-col overflow-hidden',
        'outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg',
        selected && 'z-[5] !border-primary ring-2 ring-primary/40',
        bulkMode && 'cursor-pointer',
        hasPhoto && 'cursor-zoom-in'
      )}
      data-item-id={item.id}
    >
      {/* 状态色条：过期 / 临期只在卡片顶部留一条细色条，不再用整条横幅 */}
      {(isExpired || isExpiringSoon) && (
        <span
          className={cn(
            'absolute inset-x-0 top-0 z-20 h-1',
            isExpired ? 'bg-danger' : 'bg-warn'
          )}
        />
      )}

      {/* 图片区 */}
      <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden bg-bg">
        {hasPhoto ? (
          <img
            src={displayUrl}
            alt={item.name}
            className="img-zoom h-full w-full object-cover"
            loading="lazy"
            onError={() => setImgErr(true)}
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
          />
        ) : imgErr ? (
          <div className="flex h-full w-full items-center justify-center text-text-tertiary/40">
            <ImageIcon size={28} />
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <CategoryIcon className="text-text-tertiary/25" size={34} />
          </div>
        )}

        {/* 批量选择勾选框 */}
        {bulkMode && (
          <span
            className={cn(
              'absolute left-2.5 top-2.5 z-20 flex h-6 w-6 items-center justify-center rounded-full border-2 shadow-sm transition-smooth',
              selected
                ? 'border-primary bg-primary text-on-primary'
                : 'border-white/90 bg-surface/80 text-transparent backdrop-blur group-hover:border-primary'
            )}
          >
            <Check size={13} strokeWidth={3} />
          </span>
        )}

        {/* 分类（批量模式下让位给勾选框） */}
        {!bulkMode && (
          <span className="pointer-events-none absolute left-2.5 top-2.5 z-10 inline-flex max-w-[70%] items-center gap-1 truncate rounded-full bg-surface/90 px-2 py-1 text-[11px] font-medium text-text-secondary shadow-xs backdrop-blur">
            <CategoryIcon size={12} strokeWidth={2.2} />
            <span className="truncate">{cat ? categoryDisplayName(cat, lang) : item.category || t('nav_categories')}</span>
          </span>
        )}

        {/* 多图计数 */}
        {photoCount > 1 && (
          <span className="pointer-events-none absolute bottom-2.5 left-2.5 z-10 inline-flex items-center gap-1 rounded-full bg-black/45 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
            <ImageIcon size={11} />
            {photoCount}
          </span>
        )}

        {/* 拖拽把手：仅 hover / 聚焦时出现 */}
        {canDrag && (
          <div
            onPointerDown={handleGripPointerDown}
            onKeyDown={handleGripKeyDown}
            tabIndex={0}
            role="button"
            aria-label={`${t('card_drag')}（方向键交换位置）`}
            title={t('card_drag')}
            className={cn(
              'absolute right-2.5 top-2.5 z-30 flex h-7 w-7 cursor-grab items-center justify-center rounded-full bg-surface/90 shadow-xs backdrop-blur',
              'opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-visible:opacity-100',
              'active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
            )}
          >
            <GripVertical size={14} className="text-text-tertiary" />
          </div>
        )}

        {/* 编辑 / 删除：hover 时出现在图片右下角 */}
        <div className="absolute bottom-2.5 right-2.5 z-20 flex items-center gap-0.5 rounded-full bg-surface/92 p-0.5 shadow-sm backdrop-blur opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onEdit(item) }}
            title={t('form_editTitle')}
            aria-label={t('form_editTitle')}
            className="flex h-7 w-7 items-center justify-center rounded-full text-text-secondary transition-smooth hover:bg-primary-soft hover:text-primary"
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onDelete(item) }}
            title={t('btn_delete')}
            aria-label={t('btn_delete')}
            className="flex h-7 w-7 items-center justify-center rounded-full text-text-secondary transition-smooth hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {/* 内容区 */}
      <div className="flex flex-1 flex-col p-3.5">
        <div className="flex items-start justify-between gap-2">
          <h3 className="truncate text-[15px] font-semibold leading-snug text-text-primary" title={item.name}>
            <SearchHighlight text={item.name || '—'} keyword={keyword} />
          </h3>
          {item.item_no && (
            <span className="shrink-0 pt-0.5 font-mono text-[11px] text-text-tertiary">
              #{item.item_no}
            </span>
          )}
        </div>

        {locationText && (
          <div className="mt-1.5 flex items-center gap-1 text-xs text-text-tertiary" title={locationText}>
            <MapPin size={12} className="shrink-0" />
            <span className="truncate">{locationText}</span>
          </div>
        )}

        {(lowStock || (expiry && expiry.tone !== 'ok')) && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {lowStock && (
              <span className="badge badge-danger">
                <AlertTriangle size={11} />
                {t('card_lowStock')}
              </span>
            )}
            {expiry && expiry.tone !== 'ok' && (
              <span className={cn('badge', expiry.tone === 'expired' ? 'badge-danger' : 'badge-warn')}>
                <CalendarClock size={11} />
                {expiry.tone === 'expired' ? t('card_expired') : expiry.days === 0 ? t('expiry_today') : t('card_expireIn', { n: expiry.days })}
              </span>
            )}
          </div>
        )}

        {/* 数量步进器：长按连击（按下 <300ms 单击 ±1，按住后每 120ms 重复） */}
        <div className="mt-auto flex items-center justify-between gap-2 pt-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              {...bindStepper(-1)}
              disabled={item.quantity <= 0}
              aria-label={t('card_sub1')}
              className="flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-surface text-text-secondary transition-smooth hover:border-border-strong hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Minus size={13} strokeWidth={2.5} />
            </button>
            <motion.span
              key={item.quantity}
              initial={{ scale: 0.85, opacity: 0.5 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ duration: 0.18, ease: EASE }}
              className="min-w-[2.25rem] text-center text-base font-semibold tabular-nums text-text-primary"
            >
              {item.quantity}
            </motion.span>
            <button
              type="button"
              {...bindStepper(1)}
              aria-label={t('card_add1')}
              className="flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-surface text-text-secondary transition-smooth hover:border-border-strong hover:bg-surface-hover hover:text-text-primary"
            >
              <Plus size={13} strokeWidth={2.5} />
            </button>
          </div>
          {item.min_quantity > 0 && (
            <span className="text-[11px] text-text-tertiary">
              {t('card_min')} <span className="font-medium tabular-nums">{item.min_quantity}</span>
            </span>
          )}
        </div>
      </div>

      {/* 右键菜单 */}
      {menuOpen && typeof document !== 'undefined' && document.body &&
        createPortal(
          <AnimatePresence>
            <motion.div
              ref={menuRef}
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.14, ease: EASE }}
              className="menu fixed z-[9999] w-44"
              style={{
                left: Math.min(menuOpen.x, window.innerWidth - 190),
                top: Math.min(menuOpen.y, window.innerHeight - 230),
                transformOrigin: 'top left'
              }}
            >
              <button onClick={() => handleMenuAction('edit')} className="menu-item">
                <Pencil size={14} /> {t('card_edit')}
              </button>
              <button onClick={() => handleMenuAction('add')} className="menu-item">
                <Plus size={14} /> {t('card_add1')}
              </button>
              <button onClick={() => handleMenuAction('sub')} className="menu-item">
                <Minus size={14} /> {t('card_sub1')}
              </button>
              {item.item_no && (
                <button onClick={() => handleMenuAction('copy')} className="menu-item">
                  <Copy size={14} /> {t('card_copyNo')}
                </button>
              )}
              <div className="menu-sep" />
              <button onClick={() => handleMenuAction('delete')} className="menu-item menu-item-danger">
                <Trash2 size={14} /> {t('card_delete')}
              </button>
            </motion.div>
          </AnimatePresence>,
          document.body
        )
      }
    </motion.div>
  )
}
