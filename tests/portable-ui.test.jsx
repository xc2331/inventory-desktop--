import { expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { expiryDays } from '../electron/expiry.mjs'
import { manualDefaults } from '../src/components/LifeLog/ManualActivities'
import { allowDiscard, useUnsavedChanges, hasUnsavedChanges } from '../src/hooks/useUnsavedChanges'

it('按本地自然日计算到期，不受当天具体钟点影响', () => {
  const expiry = new Date(2026, 11, 31).getTime()
  expect(expiryDays(expiry, new Date(2026, 11, 31, 23, 59, 59))).toBe(0)
  expect(expiryDays(expiry, new Date(2027, 0, 1))).toBe(-1)
  expect(expiryDays(expiry, new Date(2026, 11, 24, 15))).toBe(7)
})

it('历史活动跟随选中日期，午夜时段的起止时间也有效', () => {
  const time = new Date(2027, 0, 1, 0, 0, 15).getTime()
  expect(manualDefaults(new Date(2026,11,31).getTime(), time)).toEqual({
    start:'2026-12-31T09:00', end:'2026-12-31T10:00'
  })
  const { start,end } = manualDefaults(time,time)
  expect(start.slice(0,10)).toBe('2027-01-01')
  expect(end > start).toBe(true)
})

it('两个编辑器独立记录未保存状态，取消后继续保护，最后一个退出后清除', () => {
  const prompt = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const first = renderHook(() => useUnsavedChanges(true))
  const second = renderHook(() => useUnsavedChanges(true))
  try {
    first.unmount()
    expect(allowDiscard()).toBe(false)
    expect(hasUnsavedChanges()).toBe(true)
    second.unmount()
    expect(allowDiscard()).toBe(true)
    expect(prompt).toHaveBeenCalledTimes(1)
  } finally { prompt.mockRestore() }
})
