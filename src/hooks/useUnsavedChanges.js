import { useLayoutEffect, useSyncExternalStore } from 'react'

const editors = new Set()
const listeners = new Set()
function changed() {
  window.lingguang?.window?.dirty?.(editors.size > 0)
  for (const notify of listeners) notify()
}
function subscribe(notify) {
  listeners.add(notify)
  return () => listeners.delete(notify)
}
export const hasUnsavedChanges = () => editors.size > 0
export const useEditing = () => useSyncExternalStore(subscribe,hasUnsavedChanges)
export function allowDiscard(dirty = hasUnsavedChanges()) {
  return !dirty || window.confirm('还有未保存的修改。确定放弃这些修改吗？')
}
export function useUnsavedChanges(dirty) {
  useLayoutEffect(() => {
    if (!dirty) return
    const key = Symbol()
    editors.add(key)
    changed()
    return () => {
      editors.delete(key)
      changed()
    }
  },[!!dirty])
}
