import { cn } from 'cn'
import { useCallback, useRef } from 'react'
import { ReloadNotice } from '#/components/offline/reload-notice'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet'
import { useSheetGuard } from '#/hooks/use-discard-guard'
import { UnsavedContext } from '#/hooks/use-unsaved'

/**
 * A sheet that may hold forms: while one in it reports something unsaved
 * (`useUnsaved`), closing the sheet or leaving the page asks first. `onClose`
 * is a tap outside, Esc or the close button; a form that has saved closes the
 * sheet through `open`, and nothing asks.
 */
export function FormSheet({
  open,
  onClose,
  children,
}: {
  open: boolean
  onClose: () => void
  children: React.ReactNode
}) {
  const { setDirty, close, prompt } = useSheetGuard(open)
  // One sheet can hold several forms.
  const unsaved = useRef(0)
  const report = useCallback(() => {
    unsaved.current += 1
    setDirty(true)
    return () => {
      unsaved.current -= 1
      setDirty(unsaved.current > 0)
    }
  }, [setDirty])
  return (
    <UnsavedContext value={report}>
      <Sheet open={open} onOpenChange={(next) => !next && close(onClose)}>
        {children}
      </Sheet>
      {prompt}
    </UnsavedContext>
  )
}

/** A sheet from the bottom with a title, scrolling when its form is long. */
export function BottomSheet({
  open,
  onClose,
  title,
  hideTitle = false,
  children,
}: {
  open: boolean
  /** Asked to close: a tap outside, Esc or the close button. */
  onClose: () => void
  title: React.ReactNode
  /** The title is only for screen readers: a stepped form asks its own question (D117). */
  hideTitle?: boolean
  children: React.ReactNode
}) {
  return (
    <FormSheet open={open} onClose={onClose}>
      <SheetContent
        side="bottom"
        className="max-h-[92dvh] overflow-y-auto rounded-t-3xl"
      >
        <SheetHeader className={cn(hideTitle && 'sr-only')}>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        {/* Without a title above it, it would sit under the close button. */}
        <ReloadNotice className={cn(hideTitle && 'mt-12')} />
        {children}
      </SheetContent>
    </FormSheet>
  )
}
