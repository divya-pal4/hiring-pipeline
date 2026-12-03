import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { api } from './api.js'

const AlertsContext = createContext({ count: 0, refresh: () => {} })

// Holds the number of open stalled alerts for the navigation badge. Recruiters only
// (the endpoint returns 403 to anyone else). `refresh()` is called after a dismissal so the badge updates at once.
export function AlertsProvider({ children }) {
  const [count, setCount] = useState(0)

  const refresh = useCallback(async () => {
    try {
      setCount((await api('/alerts/count')).count)
    } catch {
      // a failed refresh keeps the last known number
    }
  }, [])

  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, 60_000) // pick up applications that have just become stalled
    return () => clearInterval(timer)
  }, [refresh])

  return <AlertsContext.Provider value={{ count, refresh }}>{children}</AlertsContext.Provider>
}

export const useAlerts = () => useContext(AlertsContext)
