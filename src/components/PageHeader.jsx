import { ArrowLeft } from 'lucide-react'
import { ToolbarContent } from './WorkspaceFrame'

export default function PageHeader({ title, subtitle, onBack, action, children }) {
  const back = onBack && (
    <button type="button" onClick={onBack} aria-label="返回" className="no-drag btn btn-ghost btn-icon btn-sm">
      <ArrowLeft size={17} />
    </button>
  )
  return (
    <ToolbarContent before={back} title={title}>
      {subtitle && <span className="hidden truncate text-xs text-text-tertiary sm:inline">{subtitle}</span>}
      {children}
      {action && <div className="no-drag ml-auto flex shrink-0 items-center gap-2">{action}</div>}
    </ToolbarContent>
  )
}
