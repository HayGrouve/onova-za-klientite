import { cn } from 'cn'

export function CenteredMessage({
  children,
  role,
  className,
}: {
  children: React.ReactNode
  /** "status" for a loading state, "alert" for an error: a screen reader announces it. */
  role?: 'status' | 'alert'
  className?: string
}) {
  return (
    <div
      role={role}
      className={cn(
        'mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 px-6 text-center',
        className,
      )}
    >
      {children}
    </div>
  )
}
