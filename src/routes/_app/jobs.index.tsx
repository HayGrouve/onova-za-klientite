import {
  ClipboardTextIcon,
  KanbanIcon,
  MagnifyingGlassIcon,
  TableIcon,
} from '@phosphor-icons/react'
import type { Icon } from '@phosphor-icons/react'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { api } from '../../../convex/_generated/api'
import { FilterChips } from '#/components/jobs/filter-chips'
import { StagesMovingNote } from '#/components/jobs/stages-moving-note'
import { JobsBoard } from '#/components/jobs/jobs-board'
import { JOB_SORT_KEYS, JobsTable } from '#/components/jobs/jobs-table'
import type { JobSortKey } from '#/components/jobs/jobs-table'
import { JobRow } from '#/components/job-row'
import { ListCard } from '#/components/list-section'
import { ListSkeleton } from '#/components/list-skeleton'
import { EmptyState, PageTitle } from '#/components/page'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '#/components/ui/input-group'
import { Tabs, TabsList, TabsTrigger } from '#/components/ui/tabs'
import { useNow } from '#/hooks/use-now'
import { useQueryKeepPrevious } from '#/hooks/use-query-keep-previous'
import { useToday } from '#/hooks/use-today'
import { useUrlText } from '#/hooks/use-url-text'
import { useViewer } from '#/hooks/use-viewer'
import { useWide } from '#/hooks/use-wide'
import { GROUP_LABEL } from '#/i18n/groups'
import { m } from '#/paraglide/messages.js'
import {
  filterFromSearch,
  filterJobs,
  isFiltering,
  parseFilterSearch,
  unshownJobs,
} from '../../../shared/board'
import type { JobFilter, JobFilterSearch } from '../../../shared/board'
import {
  nextSort,
  parseSortSearch,
  sortFromSearch,
  sortToSearch,
} from '../../../shared/sort'
import type { SortSearch } from '../../../shared/sort'
import { STAGE_GROUPS } from '../../../shared/stages'
import type { StageGroup } from '../../../shared/stages'

/**
 * The list's state lives in the address (view, tab, sort, filter), so Back
 * from a job returns to the same list. The table's tabs also have "all".
 */
type JobsSearch = {
  group?: StageGroup | 'all'
  view?: 'table'
} & JobFilterSearch &
  SortSearch<JobSortKey>

export const Route = createFileRoute('/_app/jobs/')({
  // Unknown values are set to undefined, not left out: the router would keep
  // what was typed, and the page would open a tab that doesn't exist.
  validateSearch: (search: Record<string, unknown>): JobsSearch => ({
    group:
      search.group === 'all'
        ? 'all'
        : STAGE_GROUPS.find((group) => group === search.group),
    view: search.view === 'table' ? 'table' : undefined,
    ...parseFilterSearch(search),
    ...parseSortSearch(search, JOB_SORT_KEYS),
  }),
  staticData: { layout: 'full' },
  component: JobsPage,
})

/** Changes the list's state in the address, in place: Back leaves the list, not the last click. */
function useListSearch() {
  const navigate = useNavigate({ from: Route.fullPath })
  return (patch: Partial<JobsSearch>) =>
    void navigate({
      search: (search) => ({ ...search, ...patch }),
      replace: true,
    })
}

function JobsPage() {
  const wide = useWide()
  return wide ? <WideJobsPage /> : <JobsList />
}

/**
 * A wide screen: the board by default, or the jobs as a sortable table
 * (`view=table`), with one filter for both: words, and two chips.
 */
function WideJobsPage() {
  const { words } = useViewer().business
  const search = Route.useSearch()
  const view = search.view ?? 'board'
  const today = useToday()
  const setSearch = useListSearch()
  const filter = filterFromSearch(search)
  const filterText = useUrlText(search.q ?? '', (value) =>
    setSearch({ q: value.trim() ? value : undefined }),
  )
  const chips = (
    <FilterChips
      owing={search.owing === true}
      dueThisMonth={search.due === 'month'}
      onOwing={(on) => setSearch({ owing: on ? true : undefined })}
      onDueThisMonth={(on) => setSearch({ due: on ? 'month' : undefined })}
    />
  )

  return (
    <>
      <div className="flex flex-wrap items-center gap-3 pr-4">
        <PageTitle>{words.job.plural}</PageTitle>
        {/* 5% of ink, no more: muted text on this track needs its 4.5:1. */}
        <nav
          aria-label={m.jobs_view()}
          className="mb-1 flex h-10 items-center rounded-full bg-foreground/5 p-1"
        >
          <ViewLink
            view="board"
            icon={KanbanIcon}
            label={m.jobs_view_board()}
          />
          <ViewLink view="table" icon={TableIcon} label={m.jobs_view_table()} />
        </nav>
        <InputGroup className="mb-1 ml-auto h-10 w-80 bg-card">
          <InputGroupAddon>
            <MagnifyingGlassIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            name="jobs-filter"
            spellCheck={false}
            aria-label={m.jobs_filter()}
            placeholder={m.jobs_filter_placeholder()}
            {...filterText}
          />
        </InputGroup>
      </div>
      <StagesMovingNote />
      {view === 'board' ? (
        <>
          <div className="px-4 pb-3">{chips}</div>
          <JobsBoard filter={filter} today={today} />
        </>
      ) : (
        <JobsList table filter={filter} toolbar={chips} />
      )}
    </>
  )
}

function ViewLink({
  view,
  icon: IconComponent,
  label,
}: {
  view: 'board' | 'table'
  icon: Icon
  label: string
}) {
  return (
    <Link
      from={Route.fullPath}
      to="."
      search={(search) => ({
        ...search,
        view: view === 'table' ? 'table' : undefined,
      })}
      replace
      activeOptions={{ includeSearch: true, explicitUndefined: true }}
      className="flex h-full items-center gap-1.5 rounded-full px-3.5 text-sm font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[status=active]:bg-background data-[status=active]:text-foreground data-[status=active]:shadow-sm"
    >
      <IconComponent aria-hidden className="size-4" />
      {label}
    </Link>
  )
}

const NO_FILTER: JobFilter = {}

/**
 * One stage group at a time, picked by tabs: a list on the phone, a table on
 * a wide screen, where "all" is one more tab and the filter applies.
 */
function JobsList({
  table = false,
  filter = NO_FILTER,
  toolbar,
}: {
  table?: boolean
  filter?: JobFilter
  /** Beside the tabs on a wide screen: the filter chips. */
  toolbar?: React.ReactNode
}) {
  const { business } = useViewer()
  const search = Route.useSearch()
  // Only the table has "all"; the phone's four tabs fall back to New.
  const group =
    search.group === 'all' && !table ? 'new' : (search.group ?? 'new')
  const setSearch = useListSearch()
  const today = useToday()
  const now = useNow()
  // A filter counts what it finds in every tab, so it reads all of them.
  const filtering = table && isFiltering(filter)
  const data = useQueryKeepPrevious(
    api.jobs.list,
    group === 'all' || filtering
      ? { businessId: business._id, now }
      : { businessId: business._id, group, now },
  )
  // The counts don't depend on the open tab, so they stay while another loads.
  const counts = useLatest(data?.counts)
  const { words } = business
  const sort = sortFromSearch(search)
  // Every tab empty: the business has no jobs yet, which says more than "nothing here".
  const noJobsAtAll =
    data !== undefined &&
    data.counts.new +
      data.counts.in_progress +
      data.counts.done +
      data.counts.cancelled ===
      0
  // The list holds a fixed number of rows per group, whatever the exact counts.
  const capped =
    data &&
    unshownJobs(
      data.jobs.length,
      data.counts,
      group === 'all' || filtering ? 'all' : group,
    )
  const cappedNote = capped && (
    <p className="px-4 pt-2 pb-1 text-sm text-muted-foreground">
      {/* Closed work is cut at its oldest end, so say which ones show. */}
      {group === 'done' || group === 'cancelled'
        ? m.board_closed_shown({ count: capped.shown, total: capped.total })
        : m.jobs_list_capped(capped)}
    </p>
  )
  const found = data && filterJobs(data.jobs, filter, today)
  const jobs =
    found &&
    (group === 'all' ? found : found.filter((job) => job.stageGroup === group))
  // "2/6" in a tab while filtering, as the board's columns do.
  const shown = (key: StageGroup | 'all', total: number) => {
    if (!filtering || !found) return String(total)
    const hits =
      key === 'all'
        ? found.length
        : found.filter((job) => job.stageGroup === key).length
    return `${hits}/${total}`
  }

  return (
    <>
      {!table && (
        <>
          <PageTitle>{words.job.plural}</PageTitle>
          <StagesMovingNote />
        </>
      )}
      <div className="flex flex-wrap items-center gap-3 px-4 pb-3">
        <Tabs
          value={group}
          onValueChange={(value) => setSearch({ group: value as typeof group })}
          className="w-full gap-0 lg:w-auto"
        >
          <TabsList className="w-full rounded-full bg-foreground/5 group-data-horizontal/tabs:h-11 lg:w-auto lg:min-w-120 lg:self-start">
            {STAGE_GROUPS.map((key) => (
              <TabsTrigger
                key={key}
                value={key}
                className="h-full gap-1 rounded-full px-1 text-[0.8125rem] before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] lg:before:hidden"
              >
                {GROUP_LABEL[key]()}
                {counts && counts[key] > 0 && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {shown(key, counts[key])}
                  </span>
                )}
              </TabsTrigger>
            ))}
            {table && (
              <TabsTrigger
                value="all"
                className="h-full gap-1 rounded-full px-3 text-[0.8125rem] before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] lg:before:hidden"
              >
                {m.jobs_group_all()}
                {counts && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {shown(
                      'all',
                      counts.new +
                        counts.in_progress +
                        counts.done +
                        counts.cancelled,
                    )}
                  </span>
                )}
              </TabsTrigger>
            )}
          </TabsList>
        </Tabs>
        {toolbar}
      </div>
      {/* Mounted empty, then filled: tells a screen reader what a filter found. */}
      <p role="status" className="sr-only">
        {filtering && jobs
          ? jobs.length === 0
            ? m.jobs_filter_none()
            : m.count({ label: words.job.plural, count: jobs.length })
          : ''}
      </p>
      {!jobs ? (
        <ListSkeleton />
      ) : jobs.length === 0 ? (
        noJobsAtAll ? (
          <EmptyState
            icon={ClipboardTextIcon}
            title={m.jobs_empty_title()}
            body={m.jobs_empty_body()}
          />
        ) : (
          <EmptyState
            icon={ClipboardTextIcon}
            title={group === 'all' ? m.jobs_group_all() : GROUP_LABEL[group]()}
            body={
              data.jobs.length > 0 ? m.jobs_filter_none() : m.jobs_group_empty()
            }
          />
        )
      ) : table ? (
        <>
          <JobsTable
            jobs={jobs}
            today={today}
            sort={sort}
            onSort={(key, numeric) =>
              setSearch(sortToSearch(nextSort(sort, key, numeric)))
            }
          />
          {cappedNote}
        </>
      ) : (
        <>
          <p className="px-4 pb-1 text-sm text-muted-foreground">
            {m.count({ label: words.job.plural, count: jobs.length })}
          </p>
          <ListCard>
            {jobs.map((job) => (
              <JobRow key={job._id} job={job} today={today} />
            ))}
          </ListCard>
          {cappedNote}
        </>
      )}
    </>
  )
}

/** The value, or the last one that wasn't undefined while it reloads. */
function useLatest<T>(value: T | undefined) {
  const [latest, setLatest] = useState(value)
  if (value !== undefined && value !== latest) setLatest(value)
  return value ?? latest
}
