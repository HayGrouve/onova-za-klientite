import { useClerk } from '@clerk/tanstack-react-start'
import {
  CaretRightIcon,
  DownloadSimpleIcon,
  UploadSimpleIcon,
} from '@phosphor-icons/react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useConvex, useMutation } from 'convex/react'
import { useState } from 'react'
import { toast } from 'sonner'
import { toastError } from '#/lib/toast-error'
import { api } from '../../../convex/_generated/api'
import { LegalLinks } from '#/components/legal-links'
import { ListCard, ListSection } from '#/components/list-section'
import { SettingsPage } from '#/components/settings/settings-page'
import { Button } from '#/components/ui/button'
import { Field, FieldLabel } from '#/components/ui/field'
import { Input } from '#/components/ui/input'
import { Spinner } from '#/components/ui/spinner'
import { useRoom } from '#/hooks/use-room'
import { useViewer } from '#/hooks/use-viewer'
import { formatCount, formatSize } from '#/i18n/amounts'
import { canPickContact } from '#/lib/contacts'
import { blockedOffline, runChange } from '#/lib/change'
import { akauntUrl } from '#/lib/env'
import { errorMessage } from '#/lib/errors'
import { readExport } from '#/lib/export-data'
import { buildExportZip } from '#/lib/export-zip'
import { wipeSnapshots } from '#/lib/offline-store'
import {
  dropPushOnSignOut,
  pushSwitchedOff,
  rememberPushSwitch,
} from '#/lib/push'
import { m } from '#/paraglide/messages.js'
import { todayInSofia } from '../../../shared/dates'
import { ACCOUNT_LIMITS } from '../../../shared/limits'

export const Route = createFileRoute('/_app/settings/data')({
  component: DataSettings,
})

function DataSettings() {
  const { business } = useViewer()
  const owner = business.role === 'owner'
  return (
    <SettingsPage
      title={m.settings_data()}
      footer={<LegalLinks className="px-4" />}
    >
      <ListCard>
        <li>
          <Link
            to="/import"
            search={{ from: 'settings' }}
            className="flex min-h-16 items-center gap-3 pressable px-4 py-3"
          >
            <span
              aria-hidden
              className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground/70"
            >
              <UploadSimpleIcon className="size-5.5" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{m.data_import()}</span>
              <span className="text-sm text-muted-foreground">
                {/* Only what this device offers. */}
                {canPickContact()
                  ? m.data_import_body()
                  : m.data_import_body_file()}
              </span>
            </span>
            <CaretRightIcon className="size-5 shrink-0 text-muted-foreground/60" />
          </Link>
        </li>
        {owner && <ExportRow />}
      </ListCard>
      {owner && <Usage />}
      <DeleteMyData />
    </SettingsPage>
  )
}

/** What the account holds of what it can (D139), over all the Owner's businesses. */
function Usage() {
  const { words } = useViewer().business
  const used = useRoom()?.used
  if (!used) return null
  const row = (label: string, value: string, max: string) => (
    <li className="flex min-h-12 items-center justify-between gap-3 px-4 py-2">
      <span>{label}</span>
      <span className="text-muted-foreground tabular-nums">
        {m.limit_usage_row({ used: value, max })}
      </span>
    </li>
  )
  const counted = (label: string, what: 'clients' | 'jobs') =>
    row(label, formatCount(used[what]), formatCount(ACCOUNT_LIMITS[what]))
  return (
    <ListSection
      title={m.limit_usage_title()}
      footer={
        <p className="px-4 text-sm text-pretty text-muted-foreground">
          {m.limit_usage_help()}
        </p>
      }
    >
      {counted(words.client.plural, 'clients')}
      {counted(words.job.plural, 'jobs')}
      {row(
        m.limit_usage_files(),
        formatSize(used.storageBytes),
        formatSize(ACCOUNT_LIMITS.storageBytes),
      )}
    </ListSection>
  )
}

function ExportRow() {
  const { business } = useViewer()
  const convex = useConvex()
  const [busy, setBusy] = useState(false)
  const download = async () => {
    // Only before it starts: a running export waits for the connection.
    if (blockedOffline()) return
    setBusy(true)
    try {
      const data = await readExport((at) =>
        convex.query(api.dataExport.page, { businessId: business._id, at }),
      )
      const zip = buildExportZip(data)
      const url = URL.createObjectURL(
        new Blob([zip.slice().buffer], {
          type: 'application/zip',
        }),
      )
      const link = document.createElement('a')
      link.href = url
      link.download = `onova-${todayInSofia(Date.now())}.zip`
      link.click()
      // Revoking at once can cancel the download in Safari and Firefox.
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (error) {
      toastError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <li>
      <button
        type="button"
        disabled={busy}
        onClick={() => void download()}
        className="flex min-h-16 w-full items-center gap-3 pressable px-4 py-3 text-left"
      >
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground/70"
        >
          {busy ? (
            <Spinner className="size-5.5" />
          ) : (
            <DownloadSimpleIcon className="size-5.5" />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">
            {busy ? m.data_exporting() : m.data_export()}
          </span>
          <span className="text-sm text-muted-foreground">
            {m.data_export_body()}
          </span>
        </span>
      </button>
    </li>
  )
}

/**
 * Remove project data (ADR 0012): wipes this app's data and keeps you signed in.
 * The user row goes at once, so the shell starts over with a fresh business
 * and setup (`_app.tsx`). The Akaunt itself is deleted only on the hub.
 */
function DeleteMyData() {
  const deleteMyData = useMutation(api.account.deleteMyData)
  const clerk = useClerk()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const confirmed =
    typed.trim().toLocaleUpperCase('bg') === m.data_delete_word()
  return (
    <section className="mx-4 mt-6 flex flex-col gap-3 rounded-2xl border border-destructive/30 bg-card p-4 shadow-xs">
      <h2 className="font-semibold text-destructive">{m.data_delete()}</h2>
      <p className="text-sm text-pretty">{m.data_delete_body()}</p>
      <Field>
        <FieldLabel htmlFor="delete-confirm">{m.data_delete_type()}</FieldLabel>
        <Input
          id="delete-confirm"
          name="delete-confirm"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </Field>
      <Button
        variant="destructive"
        size="xl"
        disabled={!confirmed || busy}
        onClick={() => {
          setBusy(true)
          // A fresh start has push off on this device: the server's
          // subscriptions go with the data, and the shell must not subscribe
          // again on its own while it starts over.
          const pushWasOff = pushSwitchedOff()
          rememberPushSwitch(false)
          void runChange(async () => {
            try {
              await deleteMyData({})
            } catch (error) {
              if (!pushWasOff) rememberPushSwitch(true)
              throw error
            }
            await wipeSnapshots()
            // The rows are gone already, so only the browser unsubscribes.
            await dropPushOnSignOut(async () => {})
          }).then((deleted) => {
            if (!deleted.done) {
              setBusy(false)
              return
            }
            toast.success(m.data_deleted())
          })
        }}
      >
        {busy && <Spinner data-icon="inline-start" />}
        {busy ? m.data_deleting() : m.data_delete_confirm()}
      </Button>
      <p className="text-sm text-pretty text-muted-foreground">
        {m.data_akaunt_before()}
        <a
          href={akauntUrl(clerk)}
          className="font-medium text-foreground underline underline-offset-4 outline-none focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {m.data_akaunt_link()}
        </a>
        {m.data_akaunt_after()}
      </p>
    </section>
  )
}
