import { useState } from 'react'
import { reloadToNewest } from '#/lib/new-version'

/** "Try again" for a screen only a reload can fix: `loading` until the page goes. */
export function useReloadToNewest() {
  const [loading, setLoading] = useState(false)
  return {
    loading,
    reloadToNewest: () => {
      setLoading(true)
      void reloadToNewest()
    },
  }
}
