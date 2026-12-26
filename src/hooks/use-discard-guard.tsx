import { useBlocker } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { DiscardSheet } from '#/components/discard-sheet'
import { useStableCallback } from '#/hooks/use-stable-callback'
import { useUnsaved } from '#/hooks/use-unsaved'
import { holdReload } from '#/lib/reload-hold'

// Above zero while something leaves that the person already agreed to: every
// guard stands down for it, so one way out never asks twice.
let agreed = 0

/** The router asks its blockers within microtasks, so by the next task the guards can be back on. */
async function leaveAgreed(leave: () => unknown) {
  agreed += 1
  try {
    await leave()
  } finally {
    setTimeout(() => (agreed -= 1))
  }
}

// The questions of the page guards that have something unsaved.
const questions = new Set<() => Promise<boolean>>()

/**
 * For a way out that changes something before it navigates (switching the
 * business): asks the page's guard first, and runs `leave` only once nothing
 * unsaved is in the way. The guards stand down while it runs, and are back on
 * if it fails.
 */
export async function askThenLeave(leave: () => unknown) {
  for (const ask of questions) if (!(await ask())) return
  await leaveAgreed(leave)
}

/**
 * Guards a sheet that holds a form. The form reports whether it has unsaved
 * changes through `setDirty`; the sheet closes through `close`, which asks
 * first when there are some, and so does leaving the page under it (Back, a
 * link) or closing the tab. Render `prompt` next to the sheet. With `open`, a
 * sheet that is closing has nothing left to ask about, whatever its form says
 * while it goes. `FormSheet` does all of this for forms that use `useUnsaved`.
 *
 *   <Sheet open={open} onOpenChange={(next) => next ? setOpen(true) : guard.close(() => setOpen(false))}>
 *     <Form onDirtyChange={guard.setDirty} onDone={() => setOpen(false)} />
 *   </Sheet>
 *   {guard.prompt}
 */
export function useSheetGuard(open = true) {
  const dirty = useRef(false)
  const [unsaved, setUnsaved] = useState(false)
  const [pending, setPending] = useState<(() => void) | null>(null)
  // Unsaved changes also hold the app's own reload (ADR 0010).
  const release = useRef<() => void>(undefined)
  const setDirty = useCallback((next: boolean) => {
    dirty.current = next
    setUnsaved(next)
    if (next) {
      release.current ??= holdReload()
    } else {
      release.current?.()
      release.current = undefined
    }
  }, [])
  useEffect(() => () => setDirty(false), [setDirty])
  const close = useCallback((done: () => void) => {
    if (dirty.current && agreed === 0) setPending(() => done)
    else done()
  }, [])
  const isDirty = useCallback(() => open && dirty.current, [open])
  const prompt = (
    <SheetQuestion
      isDirty={isDirty}
      unsaved={unsaved}
      closing={pending !== null}
      onKeep={() => setPending(null)}
      onDiscard={() => {
        setDirty(false)
        pending?.()
        setPending(null)
      }}
    />
  )
  return { setDirty, close, prompt }
}

/** A sheet guard's one question, whether the sheet closes or the page under it goes. */
function SheetQuestion({
  isDirty,
  unsaved,
  closing,
  onKeep,
  onDiscard,
}: {
  isDirty: () => boolean
  unsaved: boolean
  closing: boolean
  onKeep: () => void
  onDiscard: () => void
}) {
  const blocker = useBlocker({
    shouldBlockFn: useCallback(
      // The sheet stays through a change of the search alone (a filter).
      ({ current, next }) =>
        isDirty() && agreed === 0 && next.pathname !== current.pathname,
      [isDirty],
    ),
    enableBeforeUnload: isDirty,
    withResolver: true,
  })
  const asking = closing || blocker.status === 'blocked'
  // A sheet around this one's guard has nothing to add to the answer.
  const go = () =>
    void leaveAgreed(() => {
      onDiscard()
      blocker.proceed?.()
    })
  // Saved while the question is open, by a save on its way or a box that
  // saves when it loses focus: there is nothing left to ask.
  const goOn = useStableCallback(go)
  useEffect(() => {
    if (asking && !unsaved) goOn()
  }, [asking, unsaved, goOn])
  return (
    <DiscardSheet
      open={asking && unsaved}
      onKeep={() => {
        onKeep()
        blocker.reset?.()
      }}
      onDiscard={go}
    />
  )
}

/**
 * Guards a page that holds a form: leaving it, or closing the tab, with
 * unsaved changes asks first. After a save, navigate away inside
 * `releaseWhile`, so the guard stands down only for that one navigation and
 * is back on if it fails. Render `prompt` on the page. `words` replaces the
 * question's default wording.
 */
export function usePageGuard(
  dirty: boolean,
  words?: Pick<
    ComponentProps<typeof DiscardSheet>,
    'title' | 'body' | 'discardLabel' | 'keepLabel'
  >,
) {
  useUnsaved(dirty)
  const released = useRef(false)
  const blocker = useBlocker({
    shouldBlockFn: useCallback(
      () => dirty && !released.current && agreed === 0,
      [dirty],
    ),
    enableBeforeUnload: dirty,
    withResolver: true,
  })
  const releaseWhile = useCallback(async <T,>(action: () => Promise<T> | T) => {
    released.current = true
    try {
      return await action()
    } finally {
      released.current = false
    }
  }, [])
  // Set while `askThenLeave` waits for the answer.
  const [asked, setAsked] = useState<((go: boolean) => void) | null>(null)
  useEffect(() => {
    if (!dirty) return
    const ask = () => new Promise<boolean>((resolve) => setAsked(() => resolve))
    questions.add(ask)
    return () => void questions.delete(ask)
  }, [dirty])
  const answer = (go: boolean) => {
    asked?.(go)
    setAsked(null)
  }
  const prompt = (
    <DiscardSheet
      open={asked !== null || blocker.status === 'blocked'}
      onKeep={() => {
        answer(false)
        blocker.reset?.()
      }}
      onDiscard={() => {
        answer(true)
        void leaveAgreed(() => blocker.proceed?.())
      }}
      {...words}
    />
  )
  return { releaseWhile, prompt }
}
