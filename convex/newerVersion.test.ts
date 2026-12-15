// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest'
import { api } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { getDoc, setupBusiness, setupConvex } from './test.setup'

// A form left open elsewhere doesn't save over a newer change (D129).

const jobForm = (job: Doc<'jobs'>) => ({
  title: job.title,
  typedPriceCents: job.typedPriceCents ?? null,
  dueDate: job.dueDate ?? null,
  address: job.address ?? null,
  notes: job.notes ?? null,
  extra: job.extra,
})

const clientForm = (client: Doc<'clients'>) => ({
  name: client.name,
  kind: client.kind,
  phones: client.phones,
  email: client.email ?? null,
  address: client.address ?? null,
  note: client.note ?? null,
  extra: client.extra,
})

const line = (id: string, unitPriceCents: number) => ({
  id,
  description: `Ред ${id}`,
  quantity: 1,
  unitPriceCents,
})

async function withJob() {
  const t = setupConvex()
  const b = await setupBusiness(t)
  const { owner, businessId } = b
  const fieldId = await owner.mutation(api.fields.add, {
    businessId,
    target: 'job',
    name: 'Материал',
    type: 'text',
    showInList: false,
  })
  const otherFieldId = await owner.mutation(api.fields.add, {
    businessId,
    target: 'job',
    name: 'Цвят',
    type: 'text',
    showInList: false,
  })
  const clientId = await owner.mutation(api.clients.create, {
    businessId,
    name: 'Иван Петров',
    phones: [{ number: '0888 123 456' }],
  })
  const jobId = await owner.mutation(api.jobs.create, {
    businessId,
    clientId,
    title: 'Гардероб',
    typedPriceCents: 95000,
    extra: { [fieldId]: 'дъб' },
  })
  const job = () => getDoc(t, 'jobs', jobId)
  const scope = { businessId, jobId }
  return { t, ...b, clientId, jobId, job, scope, fieldId, otherFieldId }
}

describe('a form opened before a newer change', () => {
  it('the job form is refused, and the newer note stays', async () => {
    const { owner, scope, job } = await withJob()
    const opened = jobForm(await job())
    await owner.mutation(api.jobs.update, { ...scope, notes: 'Втори етаж' })
    await expect(
      owner.mutation(api.jobs.update, {
        ...scope,
        ...opened,
        title: 'Шкаф',
        opened,
      }),
    ).rejects.toThrow(/record.changed/)
    expect(await job()).toMatchObject({
      title: 'Гардероб',
      notes: 'Втори етаж',
    })
  })

  it('an extra field changed elsewhere counts, each on its own', async () => {
    const { owner, scope, job, fieldId, otherFieldId } = await withJob()
    const opened = jobForm(await job())
    await owner.mutation(api.jobs.update, {
      ...scope,
      extra: { [fieldId]: 'дъб', [otherFieldId]: 'бял' },
    })
    // This form never showed the second field's value, so it would clear it.
    await expect(
      owner.mutation(api.jobs.update, { ...scope, ...opened, opened }),
    ).rejects.toThrow(/record.changed/)
    expect((await job()).extra[otherFieldId]).toBe('бял')
    // Saving the newer value itself loses nothing.
    await owner.mutation(api.jobs.update, {
      ...scope,
      ...opened,
      extra: { [fieldId]: 'бук', [otherFieldId]: 'бял' },
      opened,
    })
    expect((await job()).extra[fieldId]).toBe('бук')
  })

  it('a payment, a cost or a new stage on the job is no reason to refuse', async () => {
    const { owner, scope, job, stage } = await withJob()
    const opened = jobForm(await job())
    await owner.mutation(api.payments.addFromJob, {
      ...scope,
      amountCents: 10000,
      date: '2026-12-15',
      method: 'cash',
    })
    await owner.mutation(api.jobs.changeStage, {
      ...scope,
      stageId: stage('in_progress'),
    })
    await owner.mutation(api.jobs.update, {
      ...scope,
      ...opened,
      title: 'Шкаф',
      opened,
    })
    expect((await job()).title).toBe('Шкаф')
  })

  it('the lines editor is refused when the lines changed', async () => {
    const { owner, scope, job } = await withJob()
    await owner.mutation(api.jobs.setLines, {
      ...scope,
      lines: [line('a', 100)],
    })
    const opened = (await job()).lines
    await owner.mutation(api.jobs.setLines, {
      ...scope,
      lines: [line('a', 100), line('b', 5000)],
    })
    await expect(
      owner.mutation(api.jobs.setLines, {
        ...scope,
        lines: [line('a', 200)],
        opened,
      }),
    ).rejects.toThrow(/record.changed/)
    expect((await job()).priceCents).toBe(5100)
    await owner.mutation(api.jobs.setLines, {
      ...scope,
      lines: [line('a', 200)],
      opened: (await job()).lines,
    })
    expect((await job()).priceCents).toBe(200)
  })

  it('the client form is refused, and the newer phone stays', async () => {
    const { t, owner, businessId, clientId } = await withJob()
    const scope = { businessId, clientId }
    const opened = clientForm(await getDoc(t, 'clients', clientId))
    await owner.mutation(api.clients.update, {
      ...scope,
      phones: [{ number: '0888 123 456' }, { number: '0899 111 222' }],
    })
    const stale = {
      ...scope,
      name: 'Иван П. Петров',
      phones: [{ number: '0888 123 456' }],
    }
    await expect(
      owner.mutation(api.clients.update, { ...stale, opened }),
    ).rejects.toThrow(/record.changed/)
    expect((await getDoc(t, 'clients', clientId)).phones).toHaveLength(2)
  })

  it('an app version that sends no opened values saves as before', async () => {
    const { owner, scope, job } = await withJob()
    const { title } = await job()
    await owner.mutation(api.jobs.update, { ...scope, notes: 'Втори етаж' })
    await owner.mutation(api.jobs.update, { ...scope, title, notes: 'Трети' })
    expect((await job()).notes).toBe('Трети')
    await owner.mutation(api.jobs.setLines, {
      ...scope,
      lines: [line('a', 1)],
    })
    await owner.mutation(api.jobs.setLines, { ...scope, lines: [] })
    expect((await job()).lines).toEqual([])
  })
})
