import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "cn"
import { FIRST_DATE, LAST_DATE } from "../../../shared/dates"

// Local change (ADR 0005): 44 px tall with rounded-xl for phones, white on the tinted page.
// Local change: no browser autofill by default, since no field here is a
// sign-in field. A field that wants it (tel, email) passes its own.
// Local change: a date stays within the years the app accepts, so the browser
// says which field is wrong before anything is sent.
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      autoComplete="off"
      data-slot="input"
      {...(type === "date" && { min: FIRST_DATE, max: LAST_DATE })}
      className={cn(
        "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input-soft/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input-soft/30 dark:disabled:bg-input-soft/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Input }
