import { createContext, useContext, useState } from 'react'
import { createPortal } from 'react-dom'
import WindowControls from './WindowControls'

const ToolbarTarget = createContext(null)

// Only the contents of these slots change on navigation. Keep the caption,
// drag region, divider and window controls outside every page transition.
export function WorkspaceFrame({ children }) {
  const [leading, setLeading] = useState(null)
  const [title, setTitle] = useState(null)
  const [tools, setTools] = useState(null)
  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <header className="workspace-header drag-region relative z-[51] flex h-14 shrink-0 items-center gap-3 bg-surface px-4">
        <div ref={setLeading} className="shrink-0 empty:hidden" />
        <h1 ref={setTitle} className="flex min-w-0 max-w-[30%] items-center gap-2 truncate text-[15px] font-semibold leading-5 tracking-tight text-text-primary empty:hidden" />
        <div ref={setTools} className="flex h-full min-w-0 flex-1 items-center gap-3" />
        <WindowControls />
      </header>
      <ToolbarTarget.Provider value={{ leading, title, tools }}>
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </ToolbarTarget.Provider>
    </div>
  )
}

export function ToolbarContent({ before, title, children }) {
  const target = useContext(ToolbarTarget)
  if (!target) return <>{before}<h1>{title}</h1>{children}</>
  if (!target.leading || !target.title || !target.tools) return null
  return (
    <>
      {before && createPortal(before, target.leading)}
      {title && createPortal(title, target.title)}
      {createPortal(children, target.tools)}
    </>
  )
}
