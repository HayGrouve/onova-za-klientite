import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { m } from '#/paraglide/messages.js'
import { RepeatSection } from './repeat-section'

vi.mock('convex/react', () => ({ useMutation: () => vi.fn() }))
vi.mock('#/hooks/use-viewer', () => ({
  useViewer: () => ({ business: { _id: 'business' } }),
}))
vi.mock('#/hooks/use-room', () => ({ useRoom: () => undefined }))
vi.mock('#/hooks/use-today', () => ({ useToday: () => '2026-10-15' }))
vi.mock('@tanstack/react-router', () => ({
  Link: (props: { params: { jobId: string }; children: React.ReactNode }) => (
    <a href={props.params.jobId}>{props.children}</a>
  ),
}))

type Props = React.ComponentProps<typeof RepeatSection>

const week = { every: 1, unit: 'week' } as const

function show(
  repeat: Record<string, unknown> | undefined,
  series: { lastJobId: string; repeat: typeof week | null } | null = null,
) {
  return renderToStaticMarkup(
    <RepeatSection
      job={{ dueDate: '2026-10-21', repeat } as Props['job']}
      series={series as Props['series']}
      appointments={[]}
    />,
  )
}

describe('RepeatSection on a job with a next one (D141)', () => {
  it('shows a series that goes on, with the next job and the way to stop it', () => {
    // Also on a job the old "stop" marked while the series went on.
    for (const own of [
      { ...week, nextJobId: 'second' },
      { ...week, nextJobId: 'second', stoppedAt: 1 },
    ]) {
      const html = show(own, { lastJobId: 'third', repeat: week })
      expect(html).toContain('href="second"')
      expect(html).toContain(m.repeat_next_created())
      expect(html).toContain(m.repeat_stop())
    }
  })

  it('shows a stopped series as stopped, and leads to its last job', () => {
    const html = show(
      { ...week, nextJobId: 'second' },
      { lastJobId: 'third', repeat: null },
    )
    expect(html).toContain(m.repeat_off())
    expect(html).toContain('href="third"')
    expect(html).not.toContain(m.repeat_stop())
    // Turned on here, it would promise a date counted from the wrong job.
    expect(html).not.toContain(m.repeat_start())
  })
})

describe('RepeatSection on the last job', () => {
  it('goes by the job itself', () => {
    expect(show(week)).toContain(m.repeat_stop())
    expect(show({ ...week, stoppedAt: 1 })).toContain(m.repeat_start())
    expect(show(undefined)).toContain(m.repeat_start())
  })
})
