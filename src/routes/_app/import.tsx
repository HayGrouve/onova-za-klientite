import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useEffect, useState } from 'react'
import { api } from '../../../convex/_generated/api'
import { BackLink, ImportDone } from '#/components/import/import-done'
import { MappingStep } from '#/components/import/mapping-step'
import type { ColumnFields } from '#/components/import/mapping-step'
import { PreviewStep } from '#/components/import/preview-step'
import { SourceStep } from '#/components/import/source-step'
import { PageTitle } from '#/components/page'
import { Spinner } from '#/components/ui/spinner'
import { usePageGuard } from '#/hooks/use-discard-guard'
import { useUnsaved } from '#/hooks/use-unsaved'
import { useViewer } from '#/hooks/use-viewer'
import { lower } from '#/i18n/words'
import { canPickContact } from '#/lib/contacts'
import { clearOutcome, useImportOutcome } from '#/lib/import-outcome'
import { m } from '#/paraglide/messages.js'
import type { ImportRow, Table } from '../../../shared/import'

export const Route = createFileRoute('/_app/import')({
  // Where the person came from, to offer the way back at the end.
  validateSearch: (search: Record<string, unknown>): { from?: 'settings' } => ({
    from: search.from === 'settings' ? 'settings' : undefined,
  }),
  staticData: { layout: 'wide' },
  component: ImportPage,
})

type Step =
  | { name: 'source' }
  | { name: 'map'; table: Table; chosen?: string[] }
  | {
      name: 'preview'
      rows: ImportRow[]
      columnFields: ColumnFields
      table?: Table
      chosen?: string[]
    }

// Setup step 8 lands here too.
function ImportPage() {
  const { business } = useViewer()
  const { role } = business
  const fields = useQuery(api.fields.list, {
    businessId: business._id,
    target: 'client',
  })
  const [step, setStep] = useState<Step>({ name: 'source' })
  const [running, setRunning] = useState(false)
  const from = Route.useSearch({ select: (search) => search.from })
  // The result is kept outside this page, so it shows even if the page was
  // rebuilt while the import ran.
  const outcome = useImportOutcome(business._id)
  // A chosen file and its columns would have to be picked again, so leaving
  // asks (D153). An import that runs goes on without this page, so the way
  // out is free then; only the app's own reload would stop it.
  const opened = step.name !== 'source' && outcome === null
  useUnsaved(opened)
  const guard = usePageGuard(opened && !running, {
    title: m.import_discard_title(),
    body: m.import_discard_body(),
    discardLabel: m.import_discard(),
    keepLabel: m.keep_editing(),
  })
  // Done with the file, before a link on the result clears the result.
  useEffect(() => {
    if (outcome) setStep({ name: 'source' })
  }, [outcome])

  if (role === 'worker') {
    return (
      <>
        <PageTitle>{m.import_title()}</PageTitle>
        <p className="px-4 text-muted-foreground">{m.import_forbidden()}</p>
      </>
    )
  }

  if (outcome) {
    return (
      <div className="flex flex-col gap-4 pb-8">
        <PageTitle>{m.import_title()}</PageTitle>
        <ImportDone
          outcome={outcome}
          clients={business.words.client.plural}
          from={from}
          onAgain={() => {
            clearOutcome()
            setStep({ name: 'source' })
          }}
        />
      </div>
    )
  }

  const clients = lower(business.words.client.plural)
  return (
    <div className="flex flex-col gap-4 pb-8">
      <PageTitle>{m.import_title()}</PageTitle>
      {step.name === 'source' && (
        <div className="flex flex-col gap-4 lg:max-w-xl">
          <p className="px-4 text-muted-foreground">
            {/* Only what this device offers: the phone's contacts are an Android Chrome feature. */}
            {canPickContact()
              ? m.import_help({ clients })
              : m.import_help_file({ clients })}
          </p>
          <SourceStep
            onContacts={(rows) =>
              setStep({ name: 'preview', rows, columnFields: {} })
            }
            onFile={(table) => setStep({ name: 'map', table })}
          />
          <div className="flex justify-center px-4 pt-2">
            <BackLink from={from} />
          </div>
        </div>
      )}
      {step.name === 'map' &&
        (fields ? (
          <MappingStep
            table={step.table}
            fields={fields
              .filter(
                (field) => field.type === 'text' || field.type === 'longText',
              )
              .map((field) => ({ id: field._id, name: field.name }))}
            canAddFields={role === 'owner'}
            chosen={step.chosen}
            onBack={() => setStep({ name: 'source' })}
            onDone={(rows, columnFields, chosen) =>
              setStep({
                name: 'preview',
                rows,
                columnFields,
                table: step.table,
                chosen,
              })
            }
          />
        ) : (
          <Spinner className="mx-auto" />
        ))}
      {step.name === 'preview' && (
        <PreviewStep
          rows={step.rows}
          columnFields={step.columnFields}
          onRunning={setRunning}
          onBack={() =>
            setStep(
              step.table
                ? { name: 'map', table: step.table, chosen: step.chosen }
                : { name: 'source' },
            )
          }
        />
      )}
      {guard.prompt}
    </div>
  )
}
