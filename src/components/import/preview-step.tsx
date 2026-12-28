import { useConvex, useMutation, useQuery } from 'convex/react'
import { useEffect, useMemo, useState } from 'react'
import { toastError } from '#/lib/toast-error'
import { api } from '../../../convex/_generated/api'
import type { ColumnFields } from '#/components/import/mapping-step'
import { PreviewTable } from '#/components/import/preview-table'
import { LimitNotice } from '#/components/limit-notice'
import { Button } from '#/components/ui/button'
import { Spinner } from '#/components/ui/spinner'
import { Switch } from '#/components/ui/switch'
import { useRoom } from '#/hooks/use-room'
import { useViewer } from '#/hooks/use-viewer'
import { runChange } from '#/lib/change'
import { errorMessage } from '#/lib/errors'
import { inBatches } from '#/lib/import-batches'
import { saveOutcome } from '#/lib/import-outcome'
import { m } from '#/paraglide/messages.js'
import {
  IMPORT_BATCH,
  foldName,
  rowStatuses,
  willImport,
} from '../../../shared/import'
import type { ImportRow } from '../../../shared/import'
import { CLIENT_LIST_MAX } from '../../../shared/search'

// The first rows, then every row that repeats or has no name, up to a cap.
const PREVIEW_FIRST = 5
const PREVIEW_MAX = 14
const LOOKUP_BATCH = 500
/** A name is searched for, spelling by spelling, so fewer go at once. */
const NAME_BATCH = 100

type Phase =
  { name: 'ready' } | { name: 'running'; done: number; total: number }

/**
 * The first rows with every mapped column, what repeats, then the import
 * itself in batches. It ends by saving its result (`saveOutcome`), which the
 * import page shows, so the result survives this screen being rebuilt.
 */
export function PreviewStep({
  rows,
  columnFields,
  onBack,
  onRunning,
}: {
  rows: ImportRow[]
  columnFields: ColumnFields
  onBack: () => void
  /** Whether the import runs: it then goes on whatever page is open. */
  onRunning: (running: boolean) => void
}) {
  const { business } = useViewer()
  const convex = useConvex()
  const clients = useQuery(api.clients.list, { businessId: business._id })
  const listCut = clients && clients.length >= CLIENT_LIST_MAX
  const addField = useMutation(api.fields.add)
  const importClients = useMutation(api.import.clients)
  const [existingPhones, setExistingPhones] = useState<Set<string> | null>(null)
  // The names the list of clients doesn't hold, when there are too many (D133).
  const [moreNames, setMoreNames] = useState<string[]>([])
  const [skipDuplicates, setSkipDuplicates] = useState(true)
  const [phase, setPhase] = useState<Phase>({ name: 'ready' })
  const plural = business.words.client.plural

  useEffect(() => {
    let cancelled = false
    const phones = [...new Set(rows.flatMap((row) => row.phones))]
    const lookup = async () => {
      const found = new Set<string>()
      for (let i = 0; i < phones.length; i += LOOKUP_BATCH) {
        const batch = phones.slice(i, i + LOOKUP_BATCH)
        for (const phone of await convex.query(api.import.duplicatesByPhone, {
          businessId: business._id,
          phones: batch,
        })) {
          found.add(phone)
        }
      }
      const named: string[] = []
      if (listCut) {
        // Only a row with no phone is matched by its name (`rowStatuses`).
        const names = [
          ...new Set(
            rows.flatMap((row) => (row.phones.length ? [] : [row.name])),
          ),
        ]
        for (let i = 0; i < names.length; i += NAME_BATCH) {
          named.push(
            ...(await convex.query(api.import.existingNames, {
              businessId: business._id,
              names: names.slice(i, i + NAME_BATCH),
            })),
          )
        }
      }
      if (cancelled) return
      setMoreNames(named)
      setExistingPhones(found)
    }
    if (listCut === undefined) return
    lookup().catch((error: unknown) => {
      if (cancelled) return
      toastError(errorMessage(error))
      setExistingPhones(new Set())
    })
    return () => {
      cancelled = true
    }
  }, [rows, convex, business._id, listCut])

  const statuses = useMemo(
    () =>
      existingPhones && clients
        ? rowStatuses(rows, {
            phones: existingPhones,
            names: new Set(
              [...clients.map((client) => client.name), ...moreNames].map(
                foldName,
              ),
            ),
          })
        : null,
    [rows, existingPhones, clients, moreNames],
  )

  const shown = rows
    .map((row, index) => ({ row, index, status: statuses?.[index] }))
    .filter(
      ({ index, status }) =>
        index < PREVIEW_FIRST || (status !== undefined && status !== 'ok'),
    )
    .slice(0, PREVIEW_MAX)

  const duplicates = statuses?.filter(
    (status) => status === 'existing' || status === 'inFile',
  ).length
  const noName = statuses?.filter((status) => status === 'noName').length

  const finish = (created: number, failed: boolean) =>
    saveOutcome({
      businessId: business._id,
      created,
      skipped: rows.length - created,
      failed,
      at: Date.now(),
    })

  const start = async () => {
    if (!statuses) return
    const chosen = rows.filter((_, i) =>
      willImport(statuses[i], skipDuplicates),
    )
    let created = 0
    setPhase({ name: 'running', done: 0, total: chosen.length })
    const ran = await runChange(async () => {
      // New fields first, only for the columns the chosen rows use.
      const fieldIds: Record<string, string> = {}
      for (const [column, target] of Object.entries(columnFields)) {
        if (target !== 'new') fieldIds[column] = target.id
        else if (chosen.some((row) => column in row.extra)) {
          fieldIds[column] = await addField({
            businessId: business._id,
            target: 'client',
            name: column,
            type: 'text',
          })
        }
      }
      await inBatches({
        rows: chosen,
        size: IMPORT_BATCH,
        send: async (batch, done) => {
          const result = await importClients({
            businessId: business._id,
            skipDuplicates,
            rows: batch.map((row) => ({
              name: row.name,
              kind: row.kind,
              phones: row.phones,
              email: row.email,
              address: row.address,
              note: row.note,
              extra: Object.fromEntries(
                Object.entries(row.extra).flatMap(([column, value]) =>
                  column in fieldIds ? [[fieldIds[column], value]] : [],
                ),
              ),
            })),
          })
          created += result.created
          setPhase({ name: 'running', done, total: chosen.length })
        },
      })
      finish(created, false)
    })
    if (!ran.done) finish(created, true)
  }

  const running = phase.name === 'running'
  useEffect(() => {
    onRunning(running)
    return () => onRunning(false)
  }, [running, onRunning])
  const importing = statuses
    ? statuses.filter((status) => willImport(status, skipDuplicates)).length
    : 0

  const left = useRoom()?.left.clients
  // While it runs, what is left goes down with every batch.
  const tooMany = !running && left !== undefined && importing > left

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 px-4">
        <h2 className="text-xl font-semibold text-balance">
          {m.import_preview_title()}
        </h2>
        <p className="text-sm text-muted-foreground">
          {m.import_found({ clients: plural, count: rows.length })}
        </p>
        {/* Always mounted, so the checking and its result are announced. */}
        <div role="status" className="flex flex-col gap-1">
          {!statuses && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner aria-hidden />
              {m.import_checking()}
            </p>
          )}
          {statuses && (duplicates ?? 0) > 0 && (
            <p className="text-sm text-muted-foreground">
              {m.import_duplicates({ count: duplicates ?? 0 })}
            </p>
          )}
          {statuses && (noName ?? 0) > 0 && (
            <p className="text-sm text-muted-foreground">
              {m.import_no_name({ count: noName ?? 0 })}
            </p>
          )}
        </div>
      </div>
      <div className="lg:px-4">
        <PreviewTable rows={shown} skipDuplicates={skipDuplicates} />
        {rows.length > shown.length && (
          <p className="px-4 py-2 text-sm text-muted-foreground lg:px-0">
            {m.import_preview_more({ count: rows.length - shown.length })}
          </p>
        )}
      </div>
      <div className="flex min-h-14 items-center gap-3 px-4">
        <label htmlFor="import-skip" className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">{m.import_skip_duplicates()}</span>
          <span className="text-sm text-muted-foreground">
            {m.import_skip_duplicates_help()}
          </span>
        </label>
        <Switch
          id="import-skip"
          checked={skipDuplicates}
          disabled={running}
          onCheckedChange={setSkipDuplicates}
        />
      </div>
      {running && (
        <p role="status" className="px-4 text-sm text-muted-foreground">
          {m.import_progress({ done: phase.done, total: phase.total })}
        </p>
      )}
      {tooMany && (
        <div className="px-4">
          <LimitNotice what="clients" left={left} />
        </div>
      )}
      <div className="flex gap-3 px-4">
        <Button
          type="button"
          variant="outline"
          size="xl"
          disabled={running}
          onClick={onBack}
        >
          {m.import_back()}
        </Button>
        <Button
          type="button"
          size="xl"
          className="flex-1"
          disabled={!statuses || running || importing === 0 || tooMany}
          onClick={() => void start()}
        >
          {running && <Spinner data-icon="inline-start" />}
          {m.import_start({ count: importing })}
        </Button>
      </div>
    </div>
  )
}
