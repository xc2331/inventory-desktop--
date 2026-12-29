import { useEffect, useState, useRef } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { CheckCircle2, AlertCircle, X } from 'lucide-react'
import { cn } from '../lib/cn'
import { EASE_SPRING, EASE } from '../lib/motion'

export default function Toast({ toast, onDone, progress }) {
  const timerRef = useRef(null)
  const [localProgress, setLocalProgress] = useState(0)
  // 带 action（如「撤销」）的 toast 停留更久，给用户反应时间
  const hasAction = !!toast?.actionLabel
  const duration = hasAction ? 5200 : 2600

  useEffect(() => {
    if (!toast) {
      setLocalProgress(0)
      return
    }
    // 重置
    setLocalProgress(0)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(onDone, duration)

    // 进度条动画（每 40ms 更新一次）
    const steps = 50
    const stepMs = duration / steps
    let step = 0
    const pTimer = setInterval(() => {
      step += 1
      setLocalProgress(step / steps)
      if (step >= steps) clearInterval(pTimer)
    }, stepMs)
    return () => {
      clearTimeout(timerRef.current)
      clearInterval(pTimer)
    }
  }, [toast, onDone])

  // 若外部注入 progress（如下载进度），优先使用外部值
  const progressValue = progress != null ? progress : (toast ? localProgress : 0)
  const isError = toast?.type === 'error'
  const hasTarget = !!toast?.targetId

  const handleClick = (e) => {
    // 如果点击的是关闭按钮或操作按钮，不处理
    if (e.target.closest('[data-close-btn]') || e.target.closest('[data-action-btn]')) return
    if (hasTarget) {
      window.dispatchEvent(new CustomEvent('locateItem', { detail: { id: toast.targetId } }))
      onDone()
    }
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 top-5 z-[80] mx-auto w-[92vw] max-w-md">
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            initial={{ opacity: 0, y: -20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.97 }}
            transition={{ duration: 0.32, ease: EASE_SPRING }}
            className="pointer-events-auto relative"
            onClick={handleClick}
            role={hasTarget ? 'button' : undefined}
            aria-label={hasTarget ? '点击定位到对应条目' : undefined}
          >
            <div
              className={cn(
                'flex items-center gap-2.5 overflow-hidden rounded-lg border bg-surface px-4 py-3 text-sm font-medium shadow-float',
                isError ? 'border-danger/30 text-danger' : 'border-border text-text-primary',
                hasTarget && 'cursor-pointer transition-smooth hover:border-primary/50'
              )}
            >
              {isError ? <AlertCircle size={18} className="shrink-0" /> : <CheckCircle2 size={18} className="shrink-0 text-primary" />}
              <span className="flex-1">{toast.message}</span>
              {/* 操作按钮（如删除后的「撤销」） */}
              {hasAction && (
                <button
                  data-action-btn
                  onClick={(e) => {
                    e.stopPropagation()
                    toast.onAction?.()
                    onDone()
                  }}
                  className="btn btn-soft btn-xs"
                >
                  {toast.actionLabel}
                </button>
              )}
              <button
                data-close-btn
                onClick={(e) => { e.stopPropagation(); onDone() }}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-text-tertiary transition-smooth hover:bg-surface-hover hover:text-text-primary"
                aria-label="关闭"
              >
                <X size={13} />
              </button>

              {/* 剩余时间进度条：贴在底边 */}
              <span className="absolute inset-x-0 bottom-0 h-0.5 bg-surface-hover">
                <span
                  className={cn('block h-full', isError ? 'bg-danger' : 'bg-primary')}
                  style={{ width: `${Math.min(100, progressValue * 100)}%` }}
                />
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
