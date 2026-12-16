import { useMutation } from 'convex/react'
import { useState } from 'react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { MethodPicker } from '#/components/money/method-picker'
import type { PaymentMethod } from '#/components/money/method-picker'
import { OlderButton } from '#/components/older-button'
import { MoneyInput } from '#/components/money/money-input'
import {
  ReviewAmount,
  ReviewSubmit,
  useReview,
} from '#/components/money/review-submit'
import { useSubmit } from '#/components/money/use-submit'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '#/components/ui/field'
import { Input } from '#/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '#/components/ui/toggle-group'
import { useUnsaved } from '#/hooks/use-unsaved'
import { formatDay } from '#/i18n/dates'
import { METHOD_LABEL } from '#/i18n/money'
import { m } from '#/paraglide/messages.js'
import { formatMoney, parseMoney } from '../../../shared/money'

/**
 * Where a refund can come from (D26): what a job was paid, or, with no job,
 * the client's credit. The limit is what is there to give back.
 */
export type RefundSource = {
  jobId?: Id<'jobs'>
  title?: string
  limitCents: number
}

const keyOf = (source: RefundSource) => source.jobId ?? 'credit'

/**
 * A refund, stored as a negative payment. The client page offers every source,
 * and with `older` says that more of them can be loaded; a job offers itself.
 */
export function RefundForm({
  businessId,
  clientId,
  sources,
  older,
  today,
  onDone,
}: {
  businessId: Id<'businesses'>
  clientId: Id<'clients'>
  sources: RefundSource[]
  older?: { loading: boolean; onMore: () => void }
  today: string
  onDone: () => void
}) {
  const refund = useMutation(api.payments.refund)
  const { busy, run } = useSubmit(onDone)
  // By what it is, not by its place: older ones come in between. With nothing
  // to start from, the person picks once there is.
  const [chosen, setChosen] = useState(() =>
    sources.length > 0 ? keyOf(sources[0]) : null,
  )
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today)
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  useUnsaved(amount.trim() !== '' || note.trim() !== '' || date !== today)
  const source = sources.find((item) => keyOf(item) === chosen)
  const amountCents = parseMoney(amount)
  const over =
    amountCents !== null &&
    source !== undefined &&
    amountCents > source.limitCents
  const valid =
    source !== undefined && amountCents !== null && amountCents > 0 && !over
  const limit = formatMoney(source?.limitCents ?? 0)
  const title = source?.title ?? ''
  const amountMissing = tried && (amountCents === null || amountCents <= 0)
  // Any edit ends the review, so what is confirmed is what is recorded.
  const review = useReview(
    JSON.stringify([source && chosen, amount, date, method, note]),
  )
  const record = () => {
    if (amountCents === null || !source) return
    void run(
      () =>
        refund({
          businessId,
          clientId,
          jobId: source.jobId,
          amountCents,
          date,
          method,
          note: note || undefined,
        }),
      m.toast_refund_added({ amount: formatMoney(amountCents) }),
    )
  }

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        if (!valid) {
          setTried(true)
          if (source) document.getElementById('refund-amount')?.focus()
          return
        }
        review.start()
      }}
    >
      <FieldGroup>
        {(sources.length > 1 || older || !source) && (
          <Field>
            <FieldLabel>{m.refund_source()}</FieldLabel>
            <ToggleGroup
              aria-label={m.refund_source()}
              value={chosen ? [chosen] : []}
              onValueChange={(next: string[]) => {
                // Tapping the chosen one again keeps it chosen.
                if (next[0]) setChosen(next[0])
              }}
              variant="outline"
              size="xl"
              orientation="vertical"
              className="w-full"
            >
              {sources.map((item) => (
                <ToggleGroupItem
                  key={keyOf(item)}
                  value={keyOf(item)}
                  className="h-auto min-h-12 justify-start py-2 text-left break-words whitespace-normal"
                >
                  {item.jobId
                    ? m.refund_source_job({
                        title: item.title ?? '',
                        amount: formatMoney(item.limitCents),
                      })
                    : m.refund_source_credit({
                        amount: formatMoney(item.limitCents),
                      })}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {older ? (
              <OlderButton
                older={{ loading: older.loading, done: false }}
                onPress={older.onMore}
              />
            ) : (
              sources.length === 0 && (
                <FieldDescription>{m.refund_source_none()}</FieldDescription>
              )
            )}
            {tried && !source && (
              <FieldError>{m.refund_source_missing()}</FieldError>
            )}
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="refund-amount">{m.pay_amount()}</FieldLabel>
          <MoneyInput
            id="refund-amount"
            label={m.pay_amount()}
            value={amount}
            onChange={setAmount}
            autoFocus
            invalid={over || amountMissing}
          />
          {amountMissing && !over && (
            <FieldError>{m.error_payment_zero()}</FieldError>
          )}
          {over ? (
            <FieldError>
              {source.jobId
                ? m.refund_over_job({ title, amount: limit })
                : m.refund_over_credit({ amount: limit })}
            </FieldError>
          ) : (
            source && (
              <FieldDescription>
                {source.jobId
                  ? m.refund_from_job({ title, amount: limit })
                  : m.refund_from_credit({ amount: limit })}
              </FieldDescription>
            )
          )}
        </Field>
        <Field>
          <FieldLabel>{m.pay_method()}</FieldLabel>
          <MethodPicker value={method} onChange={setMethod} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field>
            <FieldLabel htmlFor="refund-date">{m.pay_date()}</FieldLabel>
            <Input
              id="refund-date"
              name="date"
              type="date"
              required
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="refund-note">{m.pay_note()}</FieldLabel>
            <Input
              id="refund-note"
              name="note"
              maxLength={1000}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
        </div>
      </FieldGroup>
      <ReviewSubmit
        review={review}
        label={m.review_next()}
        confirmLabel={m.review_confirm_refund({
          amount: formatMoney(amountCents ?? 0),
        })}
        tone="destructive"
        busy={busy}
        onConfirm={record}
        summary={
          <>
            <p>
              {m.review_refund()}{' '}
              <ReviewAmount>{formatMoney(amountCents ?? 0)}</ReviewAmount>
            </p>
            <p className="text-muted-foreground">
              {METHOD_LABEL[method]()} · {formatDay(date, today)}
            </p>
            {source && (
              <p>
                {source.jobId
                  ? m.refund_split_from_job({
                      amount: formatMoney(amountCents ?? 0),
                      title,
                    })
                  : m.refund_split_from_credit({
                      amount: formatMoney(amountCents ?? 0),
                    })}
              </p>
            )}
          </>
        }
      />
    </form>
  )
}
