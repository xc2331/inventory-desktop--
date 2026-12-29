import { useEffect, useState } from 'react'
import { winControl } from '../lib/api'
import { useI18n } from '../lib/i18n'

// The four glyphs share one optical box, stroke and centre, including restore.
const glyphs = {
  minimize: 'M3 8h10',
  maximize: 'M3 3h10v10H3z',
  restore: 'M3 5.5h7.5V13H3z M5.5 3H13v7.5',
  close: 'M3.5 3.5l9 9 M12.5 3.5l-9 9'
}

function CaptionButton({ icon, label, onClick }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none"
        stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d={glyphs[icon]} />
      </svg>
    </button>
  )
}

export default function WindowControls() {
  const { t } = useI18n()
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    // Ignore a late initial reply if the window has already changed state.
    let pending = true
    const remove = winControl.onMaximizeChange(value => {
      pending = false
      setMaximized(value)
    })
    winControl.isMaximized().then(value => {
      if (pending) setMaximized(value)
    })
    return () => {
      pending = false
      remove?.()
    }
  }, [])

  return (
    <div className="window-controls no-drag flex shrink-0 items-center gap-0.5 border-l border-border pl-2">
      <CaptionButton icon="minimize" label={t('win_minimize')} onClick={winControl.minimize} />
      <CaptionButton icon={maximized ? 'restore' : 'maximize'} label={t(maximized ? 'win_restore' : 'win_maximize')} onClick={winControl.maximize} />
      <CaptionButton icon="close" label={t('win_close')} onClick={winControl.close} />
    </div>
  )
}
