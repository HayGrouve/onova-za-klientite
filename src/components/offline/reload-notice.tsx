import { ArrowClockwiseIcon, WifiSlashIcon } from '@phosphor-icons/react'
import { cn } from 'cn'
import { useSyncExternalStore } from 'react'
import { Button } from '#/components/ui/button'
import { isReloadOffered, subscribeReload } from '#/lib/reload-hold'
import { m } from '#/paraglide/messages.js'

export function useReloadOffered() {
  return useSyncExternalStore(subscribeReload, isReloadOffered, () => false)
}

/**
 * The connection hangs while something is unsaved: the person decides when to
 * reload. Shown by the shell, and again inside a sheet, which covers the page.
 */
export function ReloadNotice({ className }: { className?: string }) {
  const offered = useReloadOffered()
  if (!offered) return null
  return (
    <div
      role="status"
      className={cn(
        'mx-4 mb-2 flex flex-col gap-2 rounded-xl bg-amber-100 px-3 py-2.5 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200',
        className,
      )}
    >
      <span className="flex items-start gap-2">
        <WifiSlashIcon className="mt-px size-5 shrink-0" />
        {m.offline_stuck()}
      </span>
      <Button
        type="button"
        variant="outline"
        className="h-11 w-fit rounded-xl text-foreground"
        onClick={() => window.location.reload()}
      >
        <ArrowClockwiseIcon data-icon="inline-start" />
        {m.offline_reload()}
      </Button>
    </div>
  )
}
