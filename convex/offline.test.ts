// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import { setupBusiness, setupConvex } from './test.setup'

const TODAY = '2026-10-08'
const YESTERDAY = '2026-10-07'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-08T06:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

async function shop() {
  const t = setupConvex()
  const { owner, businessId, stage } = await setupBusiness(t)
  const clientId = await owner.mutation(api.clients.create, {
    businessId,
    name: 'Иван Петров',
  })
  return {
    owner,
    businessId,
    stage,
    /** A job with one visit, labelled as the job. */
    booked: async (title: string, date: string, endDate?: string) => {
      const jobId = await owner.mutation(api.jobs.create, {
        businessId,
        clientId,
        title,
      })
      await owner.mutation(api.appointments.add, {
        businessId,
        jobId,
        date,
        endDate,
        label: title,
      })
      return jobId
    },
    kept: async () =>
      (await owner.query(api.offline.snapshot, { businessId, today: TODAY }))
        .appointments,
  }
}

describe('offline.snapshot keeps the visits of today and the week ahead', () => {
  it('has one that started earlier and runs today, with its end', async () => {
    const { booked, kept } = await shop()
    await booked('Двудневен', YESTERDAY, TODAY)
    await booked('Приключил', '2026-10-06', YESTERDAY)
    await booked('Вчерашен', YESTERDAY)
    await booked('Днешен', TODAY)
    await booked('До петък', '2026-10-09', '2026-10-10')
    const visits = await kept()
    expect(visits.map((item) => item.label)).toEqual([
      'Двудневен',
      'Днешен',
      'До петък',
    ])
    expect(visits.map((item) => item.end)).toEqual([
      Date.parse('2026-10-08T20:59:00Z'),
      undefined,
      Date.parse('2026-10-10T20:59:00Z'),
    ])
  })

  it('leaves out the visits of a Done job, as Today does', async () => {
    const { owner, businessId, stage, booked, kept } = await shop()
    const jobId = await booked('Готов', YESTERDAY, TODAY)
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId,
      stageId: stage('done'),
    })
    await owner.mutation(api.appointments.add, {
      businessId,
      jobId,
      date: TODAY,
    })
    expect(await kept()).toEqual([])
  })
})
