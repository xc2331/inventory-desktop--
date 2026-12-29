import { useEffect, useState } from 'react'

function midnight() { return new Date().setHours(0,0,0,0) }
export default function useCalendarDay() {
  const [day,setDay] = useState(midnight)
  useEffect(() => {
    let timer
    function sync() {
      clearTimeout(timer)
      const now = new Date()
      setDay(new Date(now).setHours(0,0,0,0))
      timer = setTimeout(sync, new Date(now).setHours(24,0,0,0) - now.getTime() + 50)
    }
    sync()
    window.addEventListener('focus',sync)
    document.addEventListener('visibilitychange',sync)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus',sync)
      document.removeEventListener('visibilitychange',sync)
    }
  },[])
  return day
}
