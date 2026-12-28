# Implementation plan: v1 (Level 1, Level-2-ready data)

How Онова за клиентите goes from an empty repo to a version the first user (a solo furniture maker) uses every day. The product rules come from [`docs/product-design.md`](./product-design.md), and the doc wins over this plan. Domain words are defined in [`GLOSSARY.md`](../GLOSSARY.md). Stack choices are recorded in [`docs/adr/`](./adr/).

**Status:** milestone 0 (this plan) merged in #13 on 6 Oct 2026. Milestones 1 to 10 are built and in review as stacked PRs. Nothing is deployed to production. Vercel is linked after milestone 1 merges.

## Contents

1. [Architecture](#architecture)
2. [Convex schema draft](#convex-schema-draft)
3. [Calculated values](#calculated-values)
4. [Milestones](#milestones)
5. [Questions for the owner](#questions-for-the-owner)
6. [Decisions made during the build](#decisions-made-during-the-build)
7. [Spikes](#spikes)
8. [Done, next, open](#done-next-open)

## Architecture

```
shared/        Pure TypeScript, no Convex or browser APIs. Tested first.
  money.ts       cents, parsing "1 200,50", formatting, line totals
  allocation.ts  splitting a payment across jobs, credit, write-off
  stages.ts      stage groups, delete and move rules
  fields.ts      the field types, safe-change rules, value validation
  words.ts       renamable nouns, guessPlural, copy helpers for counts
  search.ts      transliteration fold, plate look-alikes, spaceless keys
  phone.ts       normalising to E.164 (+359…), display format
  dates.ts       calendar dates in Europe/Sofia, "днес/утре/в петък"
  setup.ts       wizard answers → settings (ported from the prototype)
  parse-line.ts  the one-line new-job parser (ported from the prototype)
convex/        Backend. Every public function is wrapped (ADR 0006).
  lib/           auth wrappers, getOwned, activity log, recompute, batches
  schema.ts      the tables below
src/
  routes/        TanStack file routes
  components/    app components; ui/ is shadcn only
  i18n/          helpers around the compiled messages (words, counts)
  lib/           browser-only helpers (offline snapshot, push, share, install)
messages/      bg.json: every UI string (Paraglide, ADR 0009)
e2e/           Playwright journeys, including the genericity check
```

Where a rule lives:

| Rule | Lives in | Tested by |
| --- | --- | --- |
| Arithmetic, parsing, folding, grammar | `shared/` | Vitest + fast-check, test-first |
| Who may do what, consistency across tables | `convex/` | `convex-test` through the real functions |
| What the screen shows | `src/` | `agent-browser` at 390×844, Playwright for main flows |

## Convex schema draft

A draft for review. Final validators land in milestone 2. All amounts are integer euro cents (ADR 0007). Calendar dates (due dates, payment and cost dates, reminder dates) are `"YYYY-MM-DD"` strings in Europe/Sofia time. Moments (appointment start and end, created times) are milliseconds since epoch. Every table except the per-person ones (`users`, `pushSubscriptions`, `deletionJobs`) has `businessId` and is only reached through the business wrappers (ADR 0006).

```ts
// ── People and access ──────────────────────────────────────────────────
users: {
  tokenIdentifier?: string           // left over, nothing reads it (ADR 0012)
  clerkUserId: string                // the Clerk subject: how a user is found (ADR 0012)
  name: string, email?: string, imageUrl?: string
  activeBusinessId?: Id<"businesses">
}  .index("by_clerk_user", ["clerkUserId"])

businesses: {
  name: string, logoFileId?: Id<"files">
  phone?: string, email?: string, address?: string
  words: {                           // renamable nouns (Customization → Names)
    client: Word, job: Word, item: Word, appointment: Word
  }                                  // Word = { singular, plural, gender: "m"|"f"|"n" }
  modules: { appointments, costs, items, reminders, services: boolean }
  jobFlow: "single" | "multi"        // new job asks "when" (single) or "by when" (multi)
  depositsOnNewJob: boolean          // wizard step 5a
  repeatDefault?: { every: number, unit: "week" | "month" }   // wizard step 6
  reminderRule?: { months: number }  // set = on
  setup: { answers: SetupAnswers, completedAt?: number }      // for "run setup again"
  noClientId?: Id<"clients">         // the built-in "No client"
  storageBytes: number               // running total of file sizes, for the limits (D139)
}

memberships: {                       // Level-2-ready: roles from day one
  businessId, userId: Id<"users">
  role: "owner" | "manager" | "worker"
  deactivatedAt?: number             // deactivated, never deleted
  notify: { morningSummary: boolean, remindersDue: boolean, overdue: boolean }
  nextSummaryAt?: number             // next 07:30 Sofia time, in UTC ms; crons are UTC only
}  .index("by_user", ["userId"]) .index("by_business_user", ["businessId", "userId"])
   .index("by_next_summary", ["nextSummaryAt"])

// ── Clients and items ─────────────────────────────────────────────────
clients: {
  businessId, kind: "person" | "company", name: string
  isNoClient: boolean                // exactly one per business; never renamed, merged or anonymized
  phones: { e164: string, label?: string }[]
  email?: string, address?: string, note?: string
  preferredChannel?: "phone" | "viber" | "sms" | "email"     // customer-ready
  consent: { service?: Consent, marketing?: Consent }         // Consent = { given: boolean, at: number }
  extra: Record<fieldId, FieldValue>
  creditCents: number                // cached, moved by the difference (ADR 0013)
  searchText: string                 // folded keys, see "Search"
  anonymizedAt?: number, mergedIntoId?: Id<"clients">
}  .index("by_business_name", ["businessId", "name"])
   .searchIndex("search", { searchField: "searchText", filterFields: ["businessId"] })

clientPhones: {                      // lookup for duplicate warnings (arrays can't be indexed)
  businessId, clientId, e164: string
}  .index("by_business_e164", ["businessId", "e164"]) .index("by_client", ["clientId"])

items: {
  businessId, clientId, name: string // e.g. "Daikin FTXM35, хол"
  extra: Record<fieldId, FieldValue>
  searchText: string
}  .index("by_client", ["clientId"]) .index("by_business", ["businessId"])
   .searchIndex("search", { searchField: "searchText", filterFields: ["businessId"] })

// ── Work ──────────────────────────────────────────────────────────────
stages: {
  businessId, name: string, order: number, color: StageColor
  group: "new" | "in_progress" | "done" | "cancelled"
  clientName?: string, visibleToClient: boolean              // customer-ready
  moving?: { runId, toId?, after?, by, startedAt, at }       // while its jobs are moved in pages (D156)
}  .index("by_business_order", ["businessId", "order"])

jobs: {
  businessId, clientId, title: string
  stageId, stageGroup: StageGroup    // group copied from the stage for indexing
  stageChangedAt: number, doneAt?: number
  lines: { id: string, description: string, quantity: number,
           unitPriceCents: number, serviceId?: Id<"services"> }[]
  typedPriceCents?: number           // used only when lines is empty
  dueDate?: string                   // "YYYY-MM-DD"
  address?: string                   // copied from the client when the job is created
  notes?: string
  itemIds: Id<"items">[]             // mirrored in jobItems for indexing
  assigneeIds: Id<"memberships">[]   // Level-2-ready; empty in Level 1
  source: "manual" | "phone" | "online"                      // customer-ready
  repeat?: { every: number, unit: "week" | "month", nextJobId?: Id<"jobs">, stoppedAt?: number }
  nextRepeatOn?: string              // set while the next job of the series is still to be created
  seriesId?: Id<"jobs">              // first job of a repeat series
  writeOff?: { amountCents: number, note: string, at: number, by: Id<"memberships"> }
  cancelReason?: string
  extra: Record<fieldId, FieldValue>
  // cached, ADR 0008
  priceCents, paidCents, costCents, balanceCents: number
  owes: boolean                      // balanceCents > 0 and group is not cancelled
  searchText: string                 // title + client name + extra fields
  createdBy: Id<"memberships">
}  .index("by_business_group_due", ["businessId", "stageGroup", "dueDate"])
   .index("by_business_stage", ["businessId", "stageId"])     // "stage still has jobs"
   .index("by_business_owes", ["businessId", "owes", "stageGroup"])
   .index("by_client", ["clientId"])
   .index("by_next_repeat", ["nextRepeatOn"])                 // cross-business cron
   .searchIndex("search", { searchField: "searchText", filterFields: ["businessId", "stageGroup"] })

jobItems: { businessId, jobId, itemId }                      // item history survives a move
jobCounts: { businessId, membershipId?, groups, stages? }     // derived by the ledger (D105): jobs per group and stage; per member for a Worker
jobAssignments: { businessId, jobId, membershipId, clientId, stageGroup, dueDate?, owes, searchText? } // derived (D106, D109): a Worker's jobs as an index, with a search index on the member
clientCounts: { businessId, clients?, recount? }               // derived (D139): how many clients, for the limits
creditChecks: { businessId, clientId, runId, startedAt, after, countedCents } // derived (ADR 0013): the recount of a long history while credit:check runs; gone when it ends
jobCountRebuilds: { businessId, runId, after, groups, stages, members } // derived (D105): the recount of a business while counts:backfill runs; gone when it ends
   .index("by_item", ["itemId"]) .index("by_job", ["jobId"])

appointments: {
  businessId, jobId?: Id<"jobs">     // no job = blocked time (Level 2)
  clientId?: Id<"clients">           // copied from the job, for the client page
  start: number, end?: number, allDay: boolean, label?: string
  assigneeIds: Id<"memberships">[]   // Level-2-ready
  resourceIds?: Id<"resources">[]    // Level 2 adds the table; no migration
  doneAt?: number, cancelledAt?: number
}  .index("by_business_start", ["businessId", "start"]) .index("by_job", ["jobId"])

services: {
  businessId, name: string, priceCents: number, order: number
  archivedAt?: number, durationMinutes?: number              // duration is Level 2
}  .index("by_business_order", ["businessId", "order"])

reminders: {
  businessId, date: string, note: string
  clientId?, jobId?, itemId?
  source: "manual" | "rule"
  status: "open" | "done" | "dismissed", closedAt?: number
}  .index("by_business_status_date", ["businessId", "status", "date"])
   .index("by_client", ["clientId"]) .index("by_job", ["jobId"]) .index("by_item", ["itemId"])

// ── Money ─────────────────────────────────────────────────────────────
payments: {
  businessId, clientId, amountCents: number                  // negative = refund
  date: string, method: "cash" | "bank" | "card" | "other"
  label?: string                     // "Капаро" for deposits
  note?: string
  allocatedCents: number             // cached sum of its allocations
  createdBy: Id<"memberships">       // a Level 2 worker can record payments
}  .index("by_business_date", ["businessId", "date"]) .index("by_client", ["clientId"])

allocations: {                       // the part of one payment applied to one job
  businessId, paymentId, jobId, clientId, amountCents: number
}  .index("by_payment", ["paymentId"]) .index("by_job", ["jobId"])

costs: {
  businessId, jobId?: Id<"jobs">     // no job = general cost (rent, fuel, tools)
  amountCents: number, date: string, label: string, note?: string
}  .index("by_business_date", ["businessId", "date"]) .index("by_job", ["jobId"])

// ── Customization ─────────────────────────────────────────────────────
fields: {
  businessId, target: "client" | "job" | "item", name: string
  type: "text" | "longText" | "number" | "money" | "date" | "yesNo" | "choice" | "photo"
  options?: { id: string, name: string, archivedAt?: number }[]   // choice only
  showInList: boolean, order: number
  archivedAt?: number                // archived, never deleted, once it holds data
  visibleToClient: boolean           // customer-ready
}  .index("by_business_target_order", ["businessId", "target", "order"])

// ── Files, history, messages ──────────────────────────────────────────
files: {
  businessId, storageId: Id<"_storage">, kind: "photo" | "file"
  mimeType: string, size: number, name?: string
  jobId?, clientId?, itemId?, fieldId?
  visibleToClient: boolean           // customer-ready
  uploadedBy: Id<"memberships">
}  .index("by_job", ["jobId"]) .index("by_client", ["clientId"]) .index("by_item", ["itemId"])
   .index("by_business", ["businessId"])

activity: {                          // every change; feeds the timelines
  businessId, actorId: Id<"memberships">
  type: "job.created" | "job.stageChanged" | "payment.added" | …   // closed list
  jobId?, clientId?, itemId?, paymentId?, costId?
  data: { … }                        // small, typed per event type (from/to, amounts)
}  .index("by_job", ["jobId"]) .index("by_client", ["clientId"]) .index("by_item", ["itemId"])
   .index("by_business", ["businessId"])

messages: {                          // customer-ready messages log
  businessId, clientId, jobId?
  channel: "phone" | "viber" | "sms" | "email", recipient: string
  kind: "manual" | "automatic", template?: string
  status: "logged" | "queued" | "sent" | "delivered" | "failed"
  note?: string, by?: Id<"memberships">
}  .index("by_client", ["clientId"]) .index("by_job", ["jobId"])

shareLinks: {                        // customer-ready, no UI in v1
  businessId, tokenHash: string      // the token itself is never stored
  target: { kind: "job" | "client", id: string }
  permission: "view" | "approve" | "book"
  expiresAt?: number, cancelledAt?: number, createdBy
}  .index("by_token_hash", ["tokenHash"])

pushSubscriptions: {                 // one per device; removed on a 404 or 410 from the push service
  userId, endpoint: string, keys: { p256dh: string, auth: string }
  userAgent?: string, lastSuccessAt?: number
}  .index("by_user", ["userId"]) .index("by_endpoint", ["endpoint"])

deletionJobs: {                      // account deletion runs in batches; this tracks progress
  userId, businessIds: Id<"businesses">[], table: string, status: "running" | "done"
}
```

**Level-2-ready without a migration.** Memberships with roles, `assigneeIds` on jobs and appointments, appointments without a job, and the six customer-ready structures exist from the first schema. Level 2 later adds new tables (`resources`, `timeEntries`, invitations) and optional fields. Neither of those changes existing documents.

**Counting for the limits (D139).** Jobs: `jobCounts` (D105). Clients: `clientCounts`. Storage: `businesses.storageBytes`, kept up to date by the file mutations.

**Search.** Every searchable record stores a `searchText` built by one pure function in `shared/search.ts`. For each value it adds:
- the transliteration fold (Иван → ivan);
- the plate look-alike fold, which maps the 12 letters shared by Bulgarian plates (А В Е К М Н О Р С Т У Х ↔ A B E K M H O P C T Y X) to one alphabet;
- a spaceless copy of short values, so `CA1234BP` finds `СА 1234 ВР`.

Queries are folded the same way. Extra field values are included. Renaming a choice option or a client reschedules a batched rebuild of the affected `searchText` values.

Why it's folded to Latin before it's stored:
- Convex's search tokenizer does no transliteration or folding.
- It prefix-matches only the last query word.
- It silently drops terms longer than 32 bytes, which is any Cyrillic word of about 16 letters or more.

Storing Latin keys avoids all three. Phone lookups (duplicates) use the ordinary `clientPhones` index instead. `convex-test` fakes search loosely, so the folding is tested as pure functions in `shared/search.ts`, and search itself is checked against a real dev deployment. Each search query is billed by the size of the whole search index, which is fine at Level 1 sizes. Revisit if it shows up in usage.

## Calculated values

None of these can be typed by a user. The cached ones are recomputed in the same mutation that changes a source (ADR 0008); client credit moves by the difference that change makes (ADR 0013).

| Value | Formula | Stored? |
| --- | --- | --- |
| Line total | `round(quantity × unitPriceCents)` | No |
| Job price | Sum of line totals, or `typedPriceCents` when there are no lines | `jobs.priceCents` |
| Job paid | Sum of the job's allocations (refund allocations are negative) | `jobs.paidCents` |
| Job balance | price − paid − write-off | `jobs.balanceCents` |
| Owes | balance > 0 and the group is not *Cancelled* | `jobs.owes` |
| Job costs | Sum of the job's costs | `jobs.costCents` |
| Job profit | paid − job costs (hidden while Costs is off) | No |
| Payment allocated | Sum of its allocations | `payments.allocatedCents` |
| Client credit | Sum of the client's payments − sum of their allocations | `clients.creditCents` |
| Received this month | Sum of payments dated in the month, refunds included | No |
| Costs this month | Sum of all costs dated in the month, job and general | No |
| Profit this month | received − costs (hidden while Costs is off) | No |
| Still owed | Sum of `balanceCents` where `owes` | No |
| Overdue | `dueDate` < today and the group is *New* or *In progress* | No, date-dependent |
| Due soon | `dueDate` within the next 3 days, same groups | No |
| Reminder due | `status = open` and `date` ≤ today | No |
| Done but unpaid | group *Done* and `owes` | No |

**Invariants**, all property-tested in milestone 2:
- the allocations of a payment have the payment's sign and never add up to more than it;
- an allocation only goes to a job of the same client;
- every cache equals a recomputation from scratch;
- price = paid + balance + write-off for every job.

## Milestones

One PR each, in this order. Each has a GitHub issue. Every milestone follows the loop in [Working loop](#working-loop).

### 0. Plan (#12)

- [x] `GLOSSARY.md`, ADRs, this plan, `AGENTS.md` and `CLAUDE.md`
- [x] One GitHub issue per milestone
- [x] Questions for the owner (below)

**Acceptance:** the owner has reviewed and answered the questions. Merged in #13. Q19 and Q21 are answered, and the rest follow their proposals unless the owner says otherwise.

### 1. Foundation (#2)

| Task | Acceptance check |
| --- | --- |
| TanStack Start at the repo root: strict TS, the `#/` alias, Nitro `vercel` preset, security headers | `pnpm dev` serves a page. `pnpm build` passes |
| shadcn `base-nova` with the prototype's `components.json`, theme tokens and Sofia Sans | A sample screen matches the prototype's look at 390×844 |
| SPA mode, plus the service worker plugin (shell and assets only for now, ADR 0010) | `pnpm build && pnpm preview`: the app opens with the network off in DevTools |
| Spike: `@clerk/tanstack-react-start` in SPA mode, with `@clerk/react` as the fallback | Sign-in, sign-out and reload all work. The choice goes in the PR |
| ESLint (TanStack config), Prettier, knip, Vitest (inside `vite.config.ts`) | `pnpm ci:preflight` passes locally |
| CI on `ubuntu-latest`: format check, lint, typecheck (app + `convex/`), knip, tests, build | Green on the PR |
| Convex project on the team's Free plan, with a disposable dev deployment, in EU (Ireland) if Free allows it (ADR 0002, Q19) | `npx convex run system:whereAmI` prints the region, and the PR records it |
| Clerk: Google + email code only, `bgBG`, Clerk's Convex integration (ADR 0003) | Sign-in works in Bulgarian on a phone viewport |
| Paraglide with `messages/bg.json` (ADR 0009), and a test that fails on Cyrillic text in components | The test fails on a planted hard-coded string |
| PWA manifest (`lang: "bg"`), icons from the sibling's sharp script with a padded maskable icon, SW registration | Chrome DevTools shows it installable. `check-icons` passes |
| `users.ensureCurrent`, then a business with defaults on first sign-in: stages, "No client", words, the owner membership | A new test user lands in their own business |
| Signed-in shell: bottom nav (Днес, {Jobs}, Клиенти, Пари) and the "+" button, a business switcher when there are two or more | Screens are empty placeholders. The nav uses the business's words |
| Dev seed `npx convex run seed:dev`: Мебели Стоянов and Хладина Сервиз with settings, stages, services, clients, and items for the AC business. Jobs and money are added in milestone 2 | Running it twice gives the same result. It refuses to run on production |
| `AGENTS.md` updated with the real commands | The commands in it work |

**Vercel** is linked only after this PR is merged, as you asked. The order is:
1. merge;
2. link, with the build command and both deploy keys from ADR 0004;
3. the first production deploy from `main`, with your OK;
4. only then preview deploys for feature branches.

Convex preview deployments work on every plan, so each PR from milestone 2 on gets its own seeded backend.

### 2. Domain core (#3)

| Task | Acceptance check |
| --- | --- |
| Full schema from the draft above | `npx convex dev --once` pushes it |
| `shared/money.ts`, `allocation.ts`, `stages.ts`, `fields.ts`, `words.ts`, `phone.ts`, `dates.ts`, written test-first | Worked examples plus fast-check properties for the invariants |
| Business wrappers, `getOwned`, role checks | A test calls every public function as a stranger and expects each one to fail |
| Activity log helper, used by every mutation | A test asserts the event for each mutation |
| `recomputeJob` and the client's credit, plus the cache-check helper | The cache check runs after every mutation test |
| Mutations: jobs (create, edit, stage change, lines, items, write-off, cancel), payments (from a job, from a client with a split, refund), costs (job and general), stages (add, rename, reorder, regroup, delete with move), fields (add, archive, restore, type change, options), "No client" | One test per rule from "Rules that are easy to get wrong" in the prompt, named after the rule |
| Seed: jobs, payments, costs and reminders for both businesses | Both businesses show realistic balances and credit |

No screens, except a dev-only page if a rule is easier to check by eye.

### 3. Setup wizard (prototype 1, variant C) (#4)

| Task | Acceptance check |
| --- | --- |
| Port `settingsFromAnswers`, `stagesFor`, `guessPlural`, `jobFormFields` and the defaults to `shared/setup.ts`, with tests | The prototype's cases pass, and skipping everything gives a working setup |
| Port the wizard copy to the translation files | No Cyrillic in components |
| `/setup`: Job form preview on top, the question below, every step skippable, change links at the end | Matches prototype C at 390×844, in both seeded setups |
| Apply the answers in one mutation through the safe-change rules (see Q12) | Running setup again never deletes a stage that holds jobs or a field that holds data |
| Settings → "Run setup again" opens it with current answers | Answers are filled in |
| Step 8 (import) links to milestone 9 | It goes to a placeholder for now |
| Flow timer (see Q15) | It records a time from opening setup to the review screen |

### 4. "+" New job (prototype 2, variant B) (#5)

| Task | Acceptance check |
| --- | --- |
| Port `parseLine` to `shared/parse-line.ts`, with money in cents and the extended search fold | All prototype examples pass, plus new tests for each segment kind |
| One-line screen with the read-back: client, title, price, deposit and date, each fixable | Matches prototype B at 390×844, in both seeded businesses |
| Client: existing (search), phone contact (Contact Picker where supported), or new | On a browser without the Contact Picker the option is hidden |
| Save in one mutation: client if new, job, deposit payment allocated to the job, appointment or due date | One activity event per record. The cache check passes |
| At most two required fields: client (or "No client") and title | Saving with only those two works |
| Flow timer | It records a time from tapping "+" to saved |

### 5. Today, Jobs and Clients (#6)

Prototype 3 was never built, so these screens come straight from the doc. Each PR lists the choices it makes.

| Task | Acceptance check |
| --- | --- |
| Today: today's appointments, upcoming, overdue, due soon, reminders due, done but unpaid | Each section is empty-safe and checked against both seeds |
| Jobs: tabs by stage group, newest first | Counts read "{Jobs}: 5", never "5 {jobs}" |
| Client page: call and Viber buttons, items, jobs, payments, credit, timeline | The Viber link opens a chat with the E.164 number |
| Job page: stage, appointments, lines, notes, linked items, timeline, photos and files | The camera opens in one tap from the job page |
| File upload to Convex storage, with size and type limits | `storageBytes` changes on upload and delete |
| Item page: fields, owner, history, move to another client | History stays after a move |

### 6. Money (#7)

| Task | Acceptance check |
| --- | --- |
| Payment from a job (auto-allocated, rest becomes credit), from a client (split), refund, write-off | Matches the invariants. The balance reads correctly on the job and client pages |
| Use client credit on a job (see Q8) | Credit goes down and the job balance goes down |
| Costs: on a job and general | Profit changes. It is hidden while Costs is off |
| Money screen: received, still owed with "who owes me", credit held, costs, profit, by month | Figures match a hand calculation on the seed |

### 7. Settings and customization (#8)

| Task | Acceptance check |
| --- | --- |
| Sections: Business, Names (with gender), Modules, Stages, Fields (tabs for clients, jobs, items; "show in list"), Services and prices, Reminders, Data, Run setup again | Each section works on its own and saves |
| "+ field" link on the client, job and item forms | A field added there shows up in Settings |
| Safe changes in the UI: archive and restore, a blocked stage delete with "move jobs to…", text ↔ long text only | Each blocked action explains why, in Bulgarian |
| Grammar check | Renaming the Job word to "Ремонт" leaves no gendered adjective or count before it anywhere |

### 8. Search, reminders, repeat and push (#9)

| Task | Acceptance check |
| --- | --- |
| One search box over clients, jobs and items | Ivan ↔ Иван, `CA1234BP` ↔ `СА 1234 ВР`, and a value from an extra field all match |
| Reminders: add, done, dismiss. Reminder rule on reaching *Done* (see Q5) | A rule reminder appears N months after the done date |
| Repeat: next job created on schedule (see Q6), stop repeating | A daily, idempotent cron over `by_next_repeat`. Tested by calling the cron's handler with fake time (`convex-test` doesn't run crons) |
| Web Push: subscribe after a user gesture, a morning summary at 07:30 Sofia time, reminders due, overdue (ADR 0011). A 15-minute cron sends to memberships whose `nextSummaryAt` has passed, through the `workpool` component | A real notification arrives on an Android phone. Sofia daylight-saving changes are covered by tests |
| iPhone: guide to "Add to Home Screen" before offering push | Shown only on iOS Safari outside the installed app |

### 9. Job summary, import, export and GDPR (#10)

| Task | Acceptance check |
| --- | --- |
| Job summary image: lines, price, deposit, balance, logo, and "Това не е фактура". Rendered with `satori` (lazy-loaded, static Onest WOFF files for Latin and Cyrillic, D123), then drawn to a canvas as PNG. The file is made when the preview opens, so the tap can share it straight away | Shared to Viber from an Android phone and an iPhone through the Web Share API. Fallbacks, in order: download, copy the image, then text through `viber://forward` |
| Import from phone contacts (Android Chrome only, feature-detected) and from Excel or CSV, mapping unknown columns to a field or a new extra field. `.xlsx` is read with `read-excel-file`, and CSV with `papaparse`. CSV in windows-1251 with `;` is decoded correctly. An old `.xls` file gets a plain message asking to save it as `.xlsx` or CSV (D20) | The 57-row sample file imports as `.xlsx` and as a Bulgarian Excel CSV. An `.xls` shows the message. Duplicates are flagged |
| Duplicate warning on a matching phone, and merging two clients | Jobs, payments, items, reminders and messages move. Credit is recomputed |
| Export all data (JSON plus CSV per table, in a zip) | Re-reading the export finds every record |
| Anonymize a client. Delete the account and its data (batched) | The jobs and money of an anonymized client remain. Nothing remains after deletion |

### 10. Offline and release hardening (#11)

| Task | Acceptance check |
| --- | --- |
| View-only offline snapshot (ADR 0010): one `offline.snapshot` query, kept in IndexedDB per user and wiped on sign-out | In airplane mode on Android and iPhone, a cold start opens today's jobs, client contacts and open jobs. Edits show a plain message. Reconnecting after a token refresh recovers |
| Accessibility pass and a Lighthouse mobile run on the preview | No serious issues. Scores go in the PR |
| Playwright E2E: sign in, setup, new job, payment, Money screen, job summary | Green in CI |
| Genericity check: the six businesses from the doc, set up through the wizard and settings alone, as E2E tests | Green. If one needs profession-specific code, stop and report |
| Production deploy, with the owner's OK | The cycle's "done" list is met on an Android phone |

### Working loop

The same for every milestone:
1. Branch `feat/<milestone>` from an up-to-date `main`.
2. Write tests first for the logic. Put UI text in the translation files.
3. Make small commits, and push the schema with `npx convex dev --once`.
4. Verify:
   - typecheck, lint, tests and build all pass;
   - every changed screen at 390×844 in `agent-browser`, in both seeded businesses, signed in as a Clerk test user;
   - screenshots of the key screens.
5. Run `/code-review` on the diff, and check auth on every Convex function.
6. Open the PR with what changed, which doc sections it covers, what was verified, what wasn't, and the screenshots. Wait for CI and the preview, then check the preview.
7. Update this plan (done, next, open), then stop and ask the owner to merge.

## Questions for the owner

Where the design doc is silent or contradicts itself, or where the prompt and the doc differ. Each has a proposed answer. The build follows the proposal unless you say otherwise.

### Contradictions

**Q1. Two-stage lists vs "each group keeps a stage".** The genericity table gives the AC technician "Насрочено → Изпълнено", and the tutor, groomer and cleaner two stages each. The safe-change rule says New, In progress and Done each keep at least one stage, so a two-stage list can't exist.
*Proposal:* keep the rule. Those businesses get a third stage they simply skip ("В работа"). The prototype already did this. The genericity E2E checks the stage names in the table plus that hidden third stage.

**Q2. "Through the wizard alone" vs "wizard and settings".** The doc says the six businesses fit "through the wizard alone". The prompt says "wizard and settings alone". The wizard can't name stages (step 3 only picks one-off vs several steps), so the furniture maker's "Оглед → Изработка → Монтаж → Готово" needs Settings.
*Proposal:* follow the prompt (wizard and settings), and change the doc's sentence to match.

**Q3. Is "Job lines" a module?** The data model table says Job line "can be switched off". The Modules list (Appointments, Costs, Items, Reminders, Service list) doesn't include it.
*Proposal:* not a module. Lines are always available but hidden behind "more" until a job has one. That keeps the switch count down, and a job with no lines simply uses the typed price.

**Q4. Which wizard answers switch which modules?** The genericity table lists "Modules on" per business: Appointments is on for the furniture maker, tutor and cleaner, and off for the AC technician, car shop and groomer. No wizard question decides Appointments, and Service list isn't on for anyone even though step 7 asks for services.
*Proposal:*
- Appointments: on by default for everyone. A one-visit business's "when" is an appointment.
- Items: from step 4.
- Costs: from step 5. It defaults to on.
- Reminders: on when step 6 is "every few months".
- Service list: on when step 7 has at least one service.

The genericity E2E then checks words, item, stages, repeat and reminder rule, not an exact module list.

### Silent spots

**Q5. Reminder rule: create or suggest?** "Suggest a reminder in N months" could mean that the app creates one, or that it asks first.
*Proposal:* when a job reaches *Done*, show a pre-filled reminder for the client, job and items, with "Добави" and "Не сега". One tap, no surprise reminders.

**Q6. When does a repeating job create the next one?**
*Proposal:* when the current job's date arrives, the next job is created one interval later. That's the appointment for one-visit businesses, the due date otherwise. So there is always exactly one upcoming job per series. A daily job runs at 03:00 Sofia time. "Stop repeating" ends the series. The next job copies the title, client, items, lines or price, address and stage *New*.

**Q7. What counts as "still owed"?** A job in progress with a deposit has a balance, but nothing is due yet.
*Proposal:* "Кой ми дължи" and "Still owed" count every job with a balance that isn't *Cancelled*, grouped by client. Done ones come first and are marked. Today's "done but unpaid" shows only *Done*.

**Q8. Using client credit on a new job.**
*Proposal:* never automatic. A job page shows "Предплатено: 200 € · Приспадни" when the client has credit, and one tap allocates it. Paying from the client page splits across open jobs oldest first, and you can change the split before saving.

**Q9. Is "капаро 300" on a new job money received?**
*Proposal:* yes. It's a payment labelled "Капаро", paid today, in cash, allocated to the new job. Method and date can be changed in the read-back.

**Q10. What is the stored gender of a renamable word used for?** The prompt asks Settings → Names to ask for the gender, but the doc's main rule is to avoid gendered words.
*Proposal:* store it and keep the v1 copy gender-neutral. Gender is only used where avoiding it reads badly. Today that is nowhere, so the first use will be flagged in a PR. The wizard's "own word" asks for singular and plural, and Settings asks for the gender.

**Q11. Anonymize: what goes?**
*Proposal:*
- Removed: name (shown as "Анонимен клиент"), phones, email, address (also the copy on the client's jobs, D130), note, the client's extra fields, consent, the client's messages log, the text of the client's reminders (D151), and files attached to the client.
- Kept: jobs (with their notes, extra fields and files), money and items.
- It can't be undone, and the activity log records it without the old values.

**Q12. "Run setup again" on a business with data.**
*Proposal:* applies the new answers through the same safe-change rules.
- Words are renamed.
- Modules are switched (hidden, never deleted).
- Stages from the new job flow are added, and existing stages are kept.
- Item fields are added, and existing ones are kept.
- Services are merged by name.

The review screen lists what will change before applying.

**Q13. A second business.** The doc says a person can belong to several, but not how they create one.
*Proposal:* Settings → Business → "Добави бизнес" runs setup for a new one. A switcher appears in the header only once there are two.

**Q14. Morning summary time and content.**
*Proposal:* 07:30 Sofia time, only when there's something to say: "Днес: 2 срещи, 1 закъснял срок, 3 напомняния". Per-member on/off switches for the summary, reminders and overdue. No time picker in v1.

**Q15. "Dev-only" timer vs timing on the first user's phone.** The phone will run the production build.
*Proposal:* a hidden flag. Opening any page with `?timing` turns it on for that device, saved in `localStorage`. While it's on, setup and new job show a small stopwatch and record times locally (never on the server). `/timing` lists them, and `?timing=off` hides it again.

**Q16. Job summary: image or PDF?**
*Proposal:* image (PNG) only in v1. Viber shows an image inline in the chat, while a PDF arrives as a file to open. PDF later if clients ask.

**Q17. "Overdue" and appointments.**
*Proposal:* only jobs are overdue: due date passed, still *New* or *In progress*. An appointment in the past is history, not overdue. "Due soon" is the next 3 days.

**Q18. Job numbers.** The doc has none.
*Proposal:* none in v1. Jobs are found by client and title. A visible number also makes the summary look more like an invoice.

### Accounts, deploys and providers

Q19–Q22 are answered.

**Q19. Convex region: please confirm before I create anything.** It's `aws-eu-west-1` (Ireland), for production, dev and previews, created with `--region eu` (ADR 0002). Usage there is billed at 1.3×. I'd also like you to set the team's default region to Europe (Ireland) in Convex Team settings. It's the one dashboard click with no CLI equivalent, and it stops any automatic path from creating a US deployment by mistake.

> **Answer (6 Oct 2026):** stay on the team's Free plan. Development data is disposable, so dev and preview deployments use what Free allows. That means EU (Ireland) if Free offers it, and otherwise the default region. The production deployment is created fresh in EU (Ireland) when the app is ready to launch, with the owner's OK. No team default region change is needed now.

**Q20. New dependencies.** These are planned, and you asked to approve unusual or large ones:

| Package | For | Notes |
| --- | --- | --- |
| `@inlang/paraglide-js` | Translation files (ADR 0009) | Compiles to typed functions, tiny at runtime |
| `libphonenumber-js` (`max` metadata) | +359 normalization | About 40 KB gz, lazy-loaded in forms. `min` accepts invalid numbers |
| `idb-keyval` | Offline snapshot | Under 1 KB |
| `web-push` | Sending push from Convex | Server only. Last release Jan 2024 |
| `satori` | Job summary image | About 183 KB gz, lazy-loaded, MPL-2.0 |
| ~~SheetJS CE 0.20.3 (`xlsx`)~~ `read-excel-file` + `papaparse` | Excel and CSV import | Both on npm and lazy-loaded. Neither reads legacy `.xls` (D20). SheetJS was rejected because its npm copy is stale with CVEs, and the fixed version is only on its own CDN |
| Convex components | See D12 | Official, pinned |

> **Answer (6 Oct 2026):** all approved, except SheetJS. Excel import uses `read-excel-file` (`.xlsx`) and `papaparse` (CSV) instead.

**Q21. Convex plan and backups.** Free has hard caps: 1M function calls, 0.5 GB database, 1 GB files, and no automatic backups. That's fine for building.
*Proposal:* stay on Free until the first user's real data goes in. Then move to Pro ($25/month) for daily backups, or Starter (pay as you go) plus a weekly manual `npx convex export`. The choice is yours; either way it's before milestone 10.

> **Answer (6 Oct 2026):** Free while developing. There is no data worth keeping, so there are no backups. Plan and backups are decided again before the production deployment is created.

> **Update (7 Oct 2026):** the team is on Starter (pay as you go), which is fine for the development cycle. Backups are decided again before real customer data goes in.
>
> **Update (28 Dec 2026):** the owner makes backups by hand with `pnpm backup` ([backup.md](./backup.md), D159).

**Q22. Merging deploys production.** With ADR 0004, a merge to `main` runs `npx convex deploy` and the Vercel production build together. So approving a merge also approves a production deploy.
*Proposal:* accept that once milestone 1's first production deploy has gone well. The alternative is the sibling's model: production only from GitHub Actions, which still runs on merge, so it's no safer, just more moving parts.

> **Answer (7 Oct 2026):** accepted. A merge to `main` deploys production through the Vercel Git integration (ADR 0004).

**Q23. File links.** Convex file URLs work for anyone who has the link (long and unguessable), until the file is deleted. They only reach signed-in members through authorized queries, but a forwarded link would still open.
*Proposal:* accept this for v1. Before share links or client-facing features, serve files through an authorized endpoint instead.

**Q24. Production domain.** A Clerk production instance needs a domain you own (`clerk.<domain>`), and `*.vercel.app` won't do. Which domain will production use? It's only needed at the end of the cycle, but the sooner the better for Google OAuth.

> **Answer (7 Oct 2026):** no domain while developing. Production stays on https://onova-za-klientite.vercel.app with the Clerk development instance (D50) until the domain is bought.
>
> **Replaced (25 Nov 2026):** production is https://klientite.onovaza.com on the shared Акаунт, the "онова за" Clerk production instance on onovaza.com (`clerk.onovaza.com`). This app has no production instance of its own and no `CLERK_SECRET_KEY` ([ADR 0012](./adr/0012-shared-akaunt.md), [HayGrouve/onova-za#33](https://github.com/HayGrouve/onova-za/issues/33)). The old host redirects to the new one.

**Q25. Google OAuth for production.** Production Google sign-in needs your own OAuth client in Google Cloud: consent screen, app name "Онова за клиентите", redirect URI from Clerk. This is a console step only you can do; I'll give you the exact values when we get there.

> **Answer (7 Oct 2026):** Google stays a sign-in option inside Clerk; nothing else handles auth. The development instance signs in with Google through Clerk's shared credentials, so nothing is needed now. Only the Clerk production instance asks for our own Google client ID and secret, so this waits for Q24.

**Q26. Error tracking.** The sibling uses Sentry. Adding it here is a new provider, so it needs your OK.
*Proposal:* not in v1. Rely on Convex logs, `npx convex logs` and Vercel's runtime logs, and revisit before other users join.

## Decisions made during the build

Details the doc doesn't cover, settled here so they can be copied into the living design doc.

| # | Area | Decision | Why |
| --- | --- | --- | --- |
| D1 | Dates | Calendar dates are `"YYYY-MM-DD"` strings in Europe/Sofia. Moments are epoch milliseconds | Due dates and payment dates have no time of day, so storing a moment would shift them across time zones |
| D2 | Time zone | One fixed zone, Europe/Sofia, for "today", months and push times | Bulgaria only. A business time zone field can come later |
| D3 | Job address | Copied from the client when the job is created, then editable | A client moving house must not rewrite where past work was done |
| D4 | Job lines | Stored inside the job document, not as their own table | A job has a handful of lines, and price must change in the same write |
| D5 | Default words | Item: "Обект". Appointment: "Среща". Job line: "Позиция". Client credit: "Предплатено" | The doc names the concepts but not every Bulgarian word. See `GLOSSARY.md` |
| D6 | New job price | A price matched from a service fills the typed price. No lines are created from the one-line entry | It keeps the new-job save to two required fields. Lines are added on the job page |
| D7 | Write-off | Stored on the job (`writeOff`), and part of the balance: price − paid − written off | The doc gives the rule but no formula |
| D8 | Search keys | Precomputed `searchText` per record, folded three ways (see Search) | Convex can only search stored text |
| D9 | Phones | E.164 through `libphonenumber-js`, with Bulgaria as the default country | Viber links and later SMS need the full number |
| D10 | Active business | Stored on the user (`activeBusinessId`), not in the URL | Short URLs for a solo user. The switcher appears only with two or more businesses |
| D11 | Vercel region | Functions in `dub1` (Dublin) | Next to Convex in Ireland. Keeps the EU story simple |
| D12 | Convex components | `convex-helpers` (wrappers), `workpool` (push fan-out), `rate-limiter` (uploads, push subscribe, search), `migrations`. All official, with versions pinned. `aggregate` only if counting gets slow | Each solves a problem we have. They are pre-1.0, hence the pins |
| D13 | Scheduled work | Crons are UTC only, so per-person times (07:30 Sofia) are stored as the next UTC moment and picked up by a 15-minute cron. Sofia's daylight-saving offset comes from `shared/dates.ts`, which is tested on both changeover days | The Convex runtime's time-zone support is undocumented |
| D14 | Uploads | Checked on the server after upload against the `_storage` metadata (size, type), and deleted if rejected. A daily cron removes uploads no record points to | Never trust the client's claim about a file |
| D15 | Rendering | SPA mode. No server rendering (ADR 0001, 0010) | Every screen is behind sign-in. A static shell is what opens offline |
| D16 | Errors | Convex throws `ConvexError({ code })`, and the client maps codes to messages | Convex never holds UI text, so translation stays in one place |
| D17 | In-app browsers | Links opened inside Viber or Facebook show "Отворете в Chrome" or "Отворете в Safari" before install or push | In-app browsers can't install a PWA or receive push, and Viber is where links get shared |
| D18 | Photos | Compressed in the browser before upload (long side 2000 px, JPEG) | Phone photos are 3–8 MB and uploads time out after 2 minutes on slow networks |
| D19 | Convex while developing | The team's Free plan. Every dev and preview deployment is disposable and holds only seed data, and so does the Free project's production deployment that Vercel production uses until launch. The real production deployment is created fresh in EU (Ireland) at launch, with the owner's OK, and Vercel's production deploy key is switched to it (Q19, Q21) | Nothing needs keeping until the first user's real data, and a region can't be changed after creation |
| D20 | Excel import | `.xlsx` through `read-excel-file`, CSV through `papaparse`, both lazy-loaded. Legacy `.xls` isn't read: the import screen asks to save the file as `.xlsx` or CSV, which any Excel since 2007 can do (Q20) | The owner chose ordinary npm packages over a vendored SheetJS. Losing `.xls` costs one extra step for an old file |
| D21 | Clerk ↔ Convex | Clerk's session token carries `aud: "convex"`, plus `name`, `email` and `picture` claims, set with `clerk config patch`. That is what Clerk's Convex integration does, and `ConvexProviderWithClerk` then uses the session token directly | The integration's dashboard switch has no CLI equivalent, and the claims are the whole of it |
| D22 | Clerk SDK | `@clerk/tanstack-react-start` works in SPA mode without `clerkMiddleware()`: sign-in, sign-out and reload all work from the static shell. `@clerk/react` isn't needed (spike 1) | Fewer moving parts; the server only serves the shell |
| D23 | Dev seed | Seed businesses carry a `seedKey`. `seed:dev` and `seed:preview` rebuild their contents in place, so ids stay stable and a second run gives the same result. They refuse unless the deployment has `ALLOW_SEED=true`, which production never gets. On such deployments, every user joins the seed businesses at first sign-in | Previews are seeded before anyone signs in, and the Clerk test users must see both businesses |
| D24 | Typed Convex env | Env vars are declared in `convex/convex.config.ts` and read from `env` in `_generated/server`, as the Convex ESLint plugin asks. `auth.config.ts` is the one exception, since it is read at push time | Typos in env names become type errors |
| D25 | Stage delete with jobs | Deleting a stage that holds jobs takes a "move jobs to" stage and moves them in the same mutation. Without one it fails with `stage.hasJobs`. A required group's last stage can't be deleted or regrouped at all | One call for the "Изтрий и премести" button, and no moment where jobs point at a missing stage |
| D26 | Refunds | A refund from a job is limited to what the job was paid. A refund without a job pays back client credit, and can't exceed it | A refund never makes a balance or credit go below what was actually received |
| D27 | Extra field values | A record's extra values are replaced as a whole on edit, except values of archived fields, which are always kept | The form only shows active fields, so archived values would otherwise be lost on every save |
| D28 | Setup and stages | A first run on a business with no jobs swaps its starting stages for the chosen flow's. After that, setup only adds a flow's missing stages, and only when the flow answer changes. Custom stages are never touched | Re-running setup with unchanged answers changes nothing, and a renamed stage list stays as the owner left it |
| D29 | Setup logo | The logo upload lives in Settings → Business (milestone 7), on top of the file uploads from milestone 5. Setup step 1 asks only for the name | Uploads need the server-side file checks (D14) first, and one place to change a logo is enough |
| D30 | One-line services | A service matches the line only when its name equals the typed title (folded). The typed title is always kept as written, with a capital first letter | "гардероб" must not pick up "Гардероб, на линеен метър" and its per-metre price |
| D31 | One-line dates | A day and month without a year that is already past means next year. A one-visit job's date without a time becomes an all-day appointment. A date without a time is never given a made-up hour | "5.01" typed in October means January. A guessed 09:00 would show on Today as a real time |
| D32 | Read-back fixes | A field fixed by hand keeps its fix until the line reads that field differently | Fixing the client, then adding the price to the line, shouldn't lose the client |
| D33 | Today | Sections in this order: today's appointments, overdue, due in 3 days, reminders due, done but unpaid, then the next 7 days of appointments. Empty sections are hidden. The device sends its Sofia date, so the list turns over at local midnight | The design lists the sections but not the order. Action first, then the week ahead |
| D34 | Jobs tabs | Four tabs by stage group, New first, newest first inside a tab. The count line reads "{Jobs}: 5" | New jobs land in New, which is where people look right after "+" |
| D35 | Rejected uploads | `files.save` deletes a rejected blob and returns `{ rejected }` instead of throwing, because a throw would roll back the delete | The blob is gone at once instead of waiting for the daily cleanup |
| D36 | Money screen | One month at a time, the current month first. Received, costs and profit are for the month; still owed, who owes me and credit held are as of now. The month's payments and costs are listed under the figures, so each figure can be checked by hand | The doc lists the figures. The lists make them trustworthy |
| D37 | Payment defaults | A payment from a job defaults to its balance, in cash, dated today. A split from a client defaults to oldest first and every row can be changed. The "Капаро" label is one tap when deposits are on | The common case is one tap, and every default can be changed |
| D38 | Settings roles | Every Settings change is owner-only on the server. Managers and workers see the sections read-only, with one line saying so | Design: Manager has "no business settings" |
| D39 | Grammar check | A unit test reads `messages/bg.json`: a business word may only follow nothing, "+", "Добави", a colon or a gender-free preposition, and `{count}` never comes before one | It turns the design doc's grammar rule into a failing test instead of a review item |
| D40 | Search keys | Every value gives its transliteration. Values with digits (plates, models) also give the plate look-alike fold and a copy without spaces. +359 phones also give the local 0… form. A query with digits is searched twice, plain and as a compact look-alike, and the results merged. Keys are cut at 32 characters | Convex matches whole words except the last, so "СА 1234 ВР" and "CA1234BP" need both forms on each side. Plain names stay free of noise keys |
| D41 | Repeat date | A job's date for repeating is its last non-cancelled appointment, else its due date. A job with neither can't repeat. The next job keeps the appointment's Sofia wall-clock time across daylight saving changes. The cron runs daily at 01:07 UTC | Q6 left "the job's date" open for jobs with both, and off-the-hour crons spread load |
| D42 | Push text | The morning summary's text is built on the server in one file (`convex/lib/pushText.ts`), as "{Срещи}: 2 · Закъснели: 1 · Напомняния: 3" | Push is sent by the server, so ADR 0009's "Convex never returns UI text" has this one exception, kept in one place |
| D43 | Summary rendering | satori is pinned to 0.32.0, the last version that embeds its layout engine. Newer ones fetch an extra `hb.wasm` that Vite serves from the wrong path. Sofia Sans ships as static woff files (Latin and Cyrillic, 400 and 700, 80 KB, OFL) in `public/fonts/`, each subset as its own family | It renders offline from the precached fonts, and digits don't fall back to boxes |
| D44 | Merge | Merging moves jobs, payments, allocations, items, reminders, appointments, files, messages and phones to the kept client. Missing contact details are filled in, and notes are joined. The merged record stays, hidden from lists, with `mergedIntoId` | Nothing is lost, and old links to the merged client still lead somewhere |
| D45 | Account deletion, now Изтрий данните (D126, ADR 0012) | The user row, push subscriptions and memberships go at once, so the person stays signed in and the next load starts over with a fresh business and setup. Businesses where the user was the only active member are then deleted table by table in batches of 200 (blobs included); shared ones keep going without them. The Clerk user is never deleted here. A verified `user.deleted` webhook (`/clerk/webhook`, each `svix-id` once in `webhookEvents`) runs the same erase by Clerk subject | Batches stay inside Convex's per-mutation limits, and a shared business isn't destroyed by one leaver; on the shared Акаунт, deleting the Clerk user would delete the person everywhere |
| D46 | Export | One owner-only query returns every business-scoped table. The browser zips `data.json` plus a UTF-8 CSV with BOM per table (`fflate`, about 8 KB) | Level 1 data fits one query. Excel opens the CSVs with Cyrillic intact |
| D47 | Offline | A cold start without signal renders a read-only app from the last IndexedDB snapshot of the last signed-in user (today, open and done-but-unpaid jobs with details, client contacts), and reloads when the signal returns. While signed in, a mid-session drop shows the banner, and forms refuse to send. Direct taps such as a stage change are still queued by Convex and sent on reconnect | ADR 0010's view offline, edit online, without a sync engine |
| D48 | Accessibility | `--muted-foreground` is darker than the prototype's (oklch 0.49) for AA contrast on muted cards. Full-screen flows use `<main>` and an `<h1>` (screen-reader only where the design has none) | axe-core showed no violations on every screen after these, except the Clerk dev badge |
| D49 | Bundle | Phone display uses the small `libphonenumber-js/min` metadata (`shared/phone-format.ts`). The full metadata is only loaded with the client form. The offline app is lazy-loaded | The main chunk went from 497 KB to 297 KB |
| D50 | Production | Production is the Convex deployment `ideal-shepherd-123` (`aws-eu-west-1`, the project's default prod) behind https://klientite.onovaza.com, Vercel functions in `dub1`, with its own VAPID keys. Since the cutover on 25 Nov 2026 it signs in through the shared Акаунт: the "онова за" Clerk production instance (`clerk.onovaza.com`, sign-in at `https://onovaza.com/vhod`), with no production instance of its own and no `CLERK_SECRET_KEY` ([ADR 0012](./adr/0012-shared-akaunt.md), [HayGrouve/onova-za#33](https://github.com/HayGrouve/onova-za/issues/33)). The old https://onova-za-klientite.vercel.app redirects there (308). Before the cutover it ran on the old host with the old "Onova za Klientite" app's development instance | One sign-in for every онова за project. The owner's dev-instance test rows were wiped at the cutover, so no real user data was lost |
| D51 | "+" line | A phone inside a segment with no commas around it ("Иван 0888123456 маса 250") splits the segment as if they were there. The phone also picks between clients with the same name | The first production check typed exactly that line, and the client was lost into the title |
| D52 | Look and motion | Pages sit on a tinted canvas (`--canvas`) with white cards: the `surface` utility, and `ListCard` for rows divided by lines. Section headings carry a quiet icon and a count; only work that needs attention now (late) is red. Detail pages and Money put each topic in its own `Panel`, heading inside: space separates topics, lines separate rows and columns. Motion is short: a page fades in, rows and cards rise in turn (`stagger`), the active nav item grows a pill, and everything stops under "reduce motion". An icon-only control gets a tooltip (`Tip`, hover and keyboard focus only), and a money term gets a tap-open "i" (`Hint`) that explains it | The owner found the screens flat and hard to read (7 Oct 2026). Tooltips don't open on touch, so the explanations a phone user needs are hints, not tooltips |
| D53 | Stage colour | A stage's colour follows its group: New and In progress blue, Done green, Cancelled red. Only the current stage on a job is filled. Settings → Етапи no longer offers a colour; the stored `color` stays in the data, unused | The owner's call (7 Oct 2026): six free colours read as childish and said nothing the name didn't. Colour now carries meaning only. Changes the design doc's customization table |
| D54 | Wide screens | From 1024 px (`lg`) the shell swaps the bottom nav for a sidebar, and each route sets its width (`staticData.layout`). Jobs become a board of four Stage-group columns (drag a card, or use its move menu; a column with several stages offers each one). Dragging uses pointer events, not HTML drag, so it works with a mouse, a pen or a finger (hold a finger still briefly first) and in embedded browsers; each card carries its stage in the top-right corner, as phone rows do or a sortable table with totals; Done and Cancelled show their latest 20. Today adds headline figures (money ones for Owner and Manager only) and puts the schedule beside what to act on. Detail pages split into two columns with `Columns`, which keeps the markup in phone order. Bottom sheets open as centred dialogs. The phone layout is unchanged | The owner's call (7 Oct 2026): people do the books and plan at a computer. No charts, so "lists to act on" still holds. Level 2's Calendar and Team reuse the sidebar entries, `Columns`, the board and the sortable table |
| D55 | Dark theme | The theme follows the system's light or dark setting: an inline script in `<head>` sets `.dark` on `<html>` before the first paint and follows a change while the app is open. Clerk's sign-in reads the same CSS variables. No in-app switch | The owner's call (7 Oct 2026): their system is dark. The dark tokens already existed; a few hard-coded greens and ambers got dark variants. A manual switch can come later if anyone asks |
| D56 | Names screen | Each word has a panel with what it means and a live example of how the app shows it ("+ Ремонт", "Ремонти", "Ремонти: 5"). The gender choice is no longer shown: nothing reads it, because the copy avoids gendered adjectives. The stored gender stays, set by setup's guess | The owner found the screen confusing (7 Oct 2026): "Род" changed nothing visible, and the words had no context |
| D57 | Settings previews | A Settings section that changes how the app looks shows the change live, drawn from the values on screen (`SettingsPreview`): beside the controls from `xl`, pinned in a short foldable strip above them on a phone and up to `xl`, as setup's Job form is. The part a change touches flashes and scrolls into view, as in setup. Modules reuses setup's Job form and a job page in miniature where a switched-off part stays as a dashed outline marked "Скрито"; Names draws the menu, the "+" button and a client page; Stages the job page's stage chips; Fields the record's form (the real inputs, inert) and its list row; Services the "+" read-back and the line picker; Reminders the rule's question with its date; Business the top of the Job summary; Notifications the morning summary. Switches that save on tap say "Запазено", like the forms | The owner's request (8 Oct 2026), after simulated users couldn't tell what a switch did without leaving the screen. Setup and Settings now explain changes the same way |
| D58 | Stage order | Each stage group's stages stay together, New first. Settings → Етапи lists the four groups as sections, each with a line on what the group means and its own add button; the arrows move a stage only inside its group, and a regrouped stage joins the end of its new group (`groupedOrder`). A new stage already joined the end of its group | A simulated user moved an In progress stage above the New one, and the job page then offered it first |
| D59 | Show in list | An extra field's "show in list" puts its value under the record's row in the lists, as "Порода: Пудел". Job rows (every list built from them, the board included), the clients list, and items on the client page, the job page and in search carry those values (`listExtra`), on the phone and in the wide tables | The switch was stored from milestone 7 but nothing read it |
| D60 | Search spellings and phones | Each word's key is its transliteration run through one lossy spelling fold, on stored keys and queries alike (y/j→i, ts/tz→c, x→ks, kh→h, chr→hr, iu→u, a final -er/-ur/-yr→-ar), so Maria, Mariya and Мария meet; a plain name still makes one key per word (D40). A phone adds its local 0… form and every ending of the number without its country code that is 4 digits or longer (about 7 keys for a mobile), so the last digits or a run from the middle find it. Client and job addresses are indexed as plain words. A record keeps at most 512 keys. The Clients list and pickers use the same fold. `npx convex run search:rebuildAll '{}'` re-keys existing records | Two simulated users searched "Maria" and the last digits of a number, the way people remember them, and found nothing |
| D61 | Today, once each | A job appears once on Today, under the most urgent of: a visit today, overdue, due soon, done but unpaid, a visit in the next 7 days (`arrangeToday`). Done and Cancelled jobs' visits stay off Today and off job rows, but aren't deleted. A visit row leads with its time and label and keeps the late marker. The wide owed card says how many jobs the figure covers and how many are done. Section order stays as D33 | Three simulated users saw the same job twice, a finished job listed as upcoming, and "late since Sunday" where the visit time should be |
| D62 | Dates from another year | `formatDay` adds the year when the date isn't in the current year ("петък, 7.11.2025 г."). History's appointment entries are formatted like the rest of the app, with their time | A payment from last year read as this year's date on the wrong weekday, and History showed raw "2026-10-08 14:00" |
| D63 | Rule reminders need a client | The reminder rule is never offered for a No client job, and `reminders.add` refuses a rule reminder without a real client | Such a reminder came due with nobody to call and showed nowhere |
| D64 | Reminders where they point | A job's page and an item's page list the open reminders pointing at them (`reminders.forJob`, `forItem`), soonest first, with a way to add one; the client page still lists all of its client's. The rule's reminder points at the job and its first item, so it shows on both. Hidden while Reminders is off | An AC technician accepted the rule's offer and then couldn't find the reminder from the job or the unit |
| D65 | Starting from a record | `/new?clientId&itemId` starts a job for that client with the item linked, and saving returns to where it started; the item page leads with "+ {Job}", "Последно: <date>" and each job's done date. `/items/new?clientId&jobId` links the new item to the job in the same write and returns to the job | The item page was a dead end: "when did I last service this unit?" had no answer, and a unit added from a job wasn't linked to it |
| D66 | Stage change feedback | A stage tap on the job page shows "Преместено в „X“" with "Върни" (undo through the same move). Reaching Done with a balance offers "Плащане" in the same toast. When the rule's reminder sheet opens, the toast waits until it closes | One tap moved or cancelled a job with no feedback and no way back |
| D67 | Chosen chips | A chosen option in a chip group is the primary tint plus a check, set once in the outline toggle (a commented local change, ADR 0005). Moving an item to another client picks first and confirms with "Премести" | A chosen payment method or item was a faint border that users missed; a stray tap moved an item at once |
| D68 | Addresses | A client's or job's address opens the map app (a Google Maps search link) | A technician on the road had to copy addresses by hand |
| D69 | Setup again | "Пусни настройката отново" starts from the business as it is now, not from the stored answers: an answer that restates what the business already is changes nothing, and the import question is asked again. The review lists every change the apply makes (name, words, flow, stages, fields, services, deposits, repeat default, reminder rule, modules), and stage lists show the result (`stagesAfter`) | A re-run silently undid renames made in Settings, and its review left out changes it then made |
| D70 | A way out of setup | Setup shows the business switcher when there are several businesses and a quiet "Пропусни всичко" that jumps to the review with the answers so far. The last question's button reads "Преглед". An owner-named item is offered only neutral fields (Описание, Бележка) | New users whose fresh business sends every page to setup had to answer all eight questions to reach another business |
| D71 | "+" phrasing | Deposit words: капаро, аванс, предплата, депозит. "платено/платих/получих/в брой N" (or "N платено") is a payment received now with no deposit label, and a bare "платено" means the whole price; a payment with no price becomes the price. Month names and short forms ("20 октомври", "20 окт"), "за/след N дни/седмици/месеца" (today plus N) and "следващия <ден>" (that weekday in the next Monday-to-Sunday week) are dates. One payment per line: a second one stays in the title, where it shows | Simulated users typed everyday Bulgarian, and the words landed in the title |
| D72 | Done on save | When the line's payment covers the price, "Запази като готово" saves the job straight into the first Done-group stage. The reminder rule isn't offered then | A paid walk-in sat in New and never reached Today |
| D73 | "+" clients and items | The read-back shows the phone it read. A phone that already belongs to a client picks that client, with the typed name one tap away and "Този телефон вече е на …"; a new name within a typo or two of a client (1 edit for 5–7 letters, 2 for 8 or more) is offered as "Име?". When the client has items, a word of the line that matches an item's name or searchable value (model, plate) links it, the rest are one tap away, and the word leaves the title only when it ends it. The toast names the saved job and opens it; leaving with a line typed asks first | The read-back created duplicate clients silently, a unit named in the line stayed unlinked, and a far-off job seemed to vanish after saving |
| D74 | Editing a payment | A payment row opens a sheet with its split ("100 € за X, 70 € предплатено"), Edit and Delete. Date, method and label always change. The amount is reallocated in the same mutation: a decrease comes off the prepaid part first, then the job; an increase goes to the job only when the whole payment was on it, up to its balance, else to prepaid (credit is never applied on its own, Q8). It never drops a job's paid total or the credit below zero, so never below what was refunded or used, and its sign never changes. A payment split over several jobs keeps its split (never re-split oldest-first, which would overwrite a split typed on purpose); below the split total the edit is refused with the minimum | A typo meant delete and re-enter, and nobody could see where a payment went |
| D75 | Money words | A new payment starts with the method of the client's latest payment, cash if none (refines D37). The job's money panel shows its costs, and its profit reads "Печалба досега" while the job is New or In progress. "Кой ми дължи" rows say how much is for finished work and how much is still in work, with call and "Плащане" buttons; the month's payments name their job or "предплатено"; the credit figure reads "Предплатено от клиенти". A refund is on the client page too, with its limit stated | Simulated users read mid-job profit as a loss, couldn't tell what "готово" meant in the debt list, and took four steps to record a debtor's payment |
| D76 | Repeat intervals | A job and setup step 6 offer every week, 2 weeks, month, 2 months, 3 months, 6 months and year (`shared/repeat.ts`). The job shows "Следваща дата: <date>" from `nextJobDate`, which the cron also uses (D41); a job with neither a visit nor a due date says it needs one. Changing a due date refreshes the next repeat | An AC technician's 3- and 6-monthly service couldn't be set, and nothing said when the next job would come |
| D77 | Reminder actions and dates | A reminder offers Готово, Отложи (утре, след седмица, след месец) and Махни, each with an undo toast; a reminder before today shows as late, and its text opens its job, item or client. Reminder dates have quick picks (Утре, След седмица, След месец, След 2, 3 и 6 месеца, След година). The rule's delays are 1, 2, 3, 6 and 12 months in setup, plus 24 in Settings | A follow-up couldn't be pushed back without being re-made, a tap removed it with no way back, and a 2-month groomer's cycle wasn't offered |
| D78 | Desk lists | The wide Jobs board and table share one filter: words matching title, client or stage name, plus "С остатък" and "Срок този месец" (Sofia month); the table also offers "Всички". A column's total follows its visible cards. Jobs, Clients and Money keep view, tab, sort, filter and month in the address, replaced rather than pushed, so Back leaves the list. Below `xl`, tables keep the money columns next to the name and move the rest under it, with an edge fade while they still scroll; board titles and client names wrap to two lines; Today's four figures stay in one row from `lg` | The weekly books at a desk couldn't answer "who still owes?" across tabs, lost the sort on Back, and lost the money columns at 1024 px |
| D79 | Keys, titles, not found | "N" opens "+" (not while typing or in a dialog) and the sidebar shows it, like Ctrl K; both match the key's position, so they work on the Bulgarian layout. A skip link comes first. Each page names the browser tab. Unknown addresses and a missing or foreign job, client or item show a Bulgarian "Не е намерено" with a way back. Long forms opened as dialogs keep their Save row in view | Simulated desk use found no shortcut for the main action, English "Not Found", and Save below the fold |
| D80 | Import | Unknown columns are skipped until the person opts in to a new field. The preview is a table of every mapped column, with skipped rows dimmed and the reason; on a wide screen it sits beside the mapping. The result survives a reload for a minute, and leads back to Settings → Данни when the import started there. The intro only offers what the device can do | An unknown column silently became a field, the preview showed only names and phones, and the result screen was lost once |
| D81 | Phones on screen | A +359 number shows the local way ("088 812 3456"); a foreign one keeps its country code. Storage and links stay E.164 (D9) | Bulgarians read and say numbers with the leading 0 |
| D82 | Toasts (position changed by D107) | Toasts sit at the bottom, just above the phone's bottom nav (`--toast-bottom`), and 1.5 rem from the bottom from `lg` | At the top they covered the header's search and business switcher, and an undo there blocked taps for seconds |
| D83 | Setup through a reload | Setup keeps its answers and step for the tab (`sessionStorage`, per business) through a reload, and drops them when setup is left inside the app or confirmed, so a later run still starts from the business as it is (D69) | A phone's pull to refresh sent a new user back to question 1 with every answer gone |
| D84 | Small desk and phone steps | An empty Today offers "+ {Job}"; the client page's jobs panel has "+ {Job}" that returns to the client; Money's payment rows open the payment itself; Esc closes "+" (with the discard question); the jobs table's tabs show "2/6" while filtering, like the board's columns | Each was one extra trip in the second round of simulated use |
| D85 | Main actions first, the rest under "Още" | A detail page opens on what is done on every visit; everything else folds under one "Още" card (`MoreSection`) that names what it holds with counts ("Позиции: 2 · История: 5") and opens in place. Opening it is remembered per kind of page on the device. The job page keeps the client, the next visit, address and due date, the stage, the money and the job's own notes and field values in view; visits, lines, costs, items, repeat, reminders, files and history fold. On a wide screen the fold sits in the right rail. Refunds and write-offs sit in a "⋯" menu beside "+ Плащане". A job that doesn't repeat shows one line with "Повтаряй" instead of seven intervals | The owner: every control on the page drew the eye at once; a few known main actions, with details one tap away (the design doc's "details behind more") |
| D86 | One step forward | The stage panel shows the current stage as a badge and one button to the next stage in order ("Напред: Готово"), never a Cancelled one; every stage waits behind "Друг етап" | Picking from five chips each time was the busiest control on the page, and the next stage is the usual move |
| D87 | Money asks once | Recording a payment or a refund, and changing a payment's amount, shows what will be recorded ("Записваш плащане 684 € · По банка · днес", the split per job, the credit left) in place of Save, with the confirm and "Назад". Focus lands on "Назад", and the confirm is disabled for its first half second, since a bottom sheet keeps it where Save was. Write-offs keep their note and red button; a date, method or label change saves directly | The owner: money must not be added to an account by accident. The payment is pre-filled with the whole balance, so one tap on Save recorded it |
| D88 | Ask before what counts as money | Moving a job to a Cancelled-group stage asks first, on the job page and on the board (drag or menu), since its rest stops counting as owed; every board move now also has an undo toast. Undoing a write-off and stopping a repeat ask first | Each was one tap, with no question and (on the board) no way back |
| D89 | What a Worker reads | A Worker's jobs are the ones listing them in `assigneeIds`. Any other job, and any client or item not on one of their jobs, is "not found", as in another business. Lists, the board, Today, search, the offline copy and the morning summary hold only their work. They see a job's own price, payments and balance (to collect on site), never costs or cost history, a client's credit or what a client owes, the board's money totals, the rest of a split payment, reminders or a client's own files. Queries behind Manager-only actions (the "+" context, the duplicate-phone check, a client's items for linking) are Manager-only. `convex/lib/scope.ts` holds the rules, and `convex/scope.test.ts` fails on any new query until its Worker reach is decided | Design: "Worker (own jobs only; can record payments but sees no totals)". Every write already checked the role, but every read showed a Worker the whole business |
| D90 | Limits on what one account can fill | `@convex-dev/rate-limiter` (0.4.1, pinned; D12) limits `files.generateUploadUrl` (60 an hour per user, 20 at once), `push.subscribe` (10 new or changed devices an hour per user; the repeat on every open is free), `businesses.createAnother` (5 a day per user) and `import.clients` (30 batches a minute per business, 100 at once). Past a limit the call fails with `rate.limited`. Also: an account holds at most 1 GB of files (`storage.full`, D139); a user keeps at most 10 push devices (the oldest goes); push keys and endpoints have length caps; `files.save` refuses a blob a `files` row already points to (so a call can never delete someone's blob); the import screen refuses files over 5 MB; sign-out first removes this device's push subscription. A push now goes out as one action per device, so a retry after a 429 or 5xx repeats only that device. `search.all` is a reactive query, which can't spend a limit; it is bounded by its small page sizes instead | A security audit found no critical issues; these close the abuse and cost paths: storage and database fill by a signed-in account, duplicate pushes, and a push that outlives the session |
| D91 | CSP in report-only first (enforced by D108) | `Content-Security-Policy-Report-Only` is set with the other headers in `vite.config.ts`. It is not enforced yet: after a period with a clean console on the preview and production (no violation from our own code), it changes to `Content-Security-Policy`. The policy's Clerk host comes from the publishable key (D111), so the production Clerk instance (D50) needs no edit | A strict policy written blind would break sign-in; report-only shows what it would block without risk |
| D92 | Reads that stay small | The offline snapshot is read once (on idle, when the app is hidden, on reconnect, every 5 minutes while open), not subscribed to. Today's money tiles read `money.headline`, not the Money screen's lists. A query that needs the time takes `now` from the device in 5-minute steps (`useNow`), so it stays cached and its 12-hour appointment window doesn't go stale. Done and Cancelled on the board were counted up to 100 ("100+"; exact since D105). Stage job counts are their own query (`businesses.stageJobCounts`), for Owners and Managers. The offline copy is wiped when a signed-out user is seen online, and when another user saves a snapshot. |
| D93 | A payment with money returned stays | A payment can't be deleted once money was refunded against it (a job's paid total or the client's credit would go below zero); the Money sheet hides Delete and says to delete the refund first. A refund can always be deleted | Same floor as editing a payment (D26); deleting a refunded payment left a job at -100 € paid |
| D94 | Gone clients take no writes | A client that was merged into another (`client.merged`) or anonymized (`client.anonymized`) takes no new job, item, payment, refund, reminder, file or edit, and can't be the target of a merge. `getLiveClient` is the one check. Merge's source and anonymize itself still work on such a client. A reminder taken from a job or item keeps that record's own client | A tab left open held the id of a client merged or anonymized since, and writes landed on a dead record |
| D95 | Anonymize reaches the history | Anonymizing a client also blanks the names in its `client.*` activity events (rows stay) and anonymizes every client merged into it, directly or in a chain, with their phones. `clients.by_merged_into` finds them | The name stayed in the client's history and in the merged duplicate |
| D96 | Money text has no leading zero group | `0,125`, `0.001` and `012` are no amounts, so they are refused instead of read as 125 €, 1 € and 12 € | A slip must not become a different amount |
| D97 | The summary is Today's lists | The morning summary counts the lists `collectToday` returns, the same code the Today screen uses: a Done job's visit and an overdue job already under a visit are not counted | The push said "Закъснели: 1" for a job Today showed under its visit |
| D98 | A monthly series keeps its day | A series that was pulled to the 28th by a short month goes back to the 31st (`repeat.anchorDay`, set on the next job). A job moved to another day starts from that day. When the creator of a series is gone, the owner creates its next job; with nobody left the series stops being retried | 31 Jan, 28 Feb, 28 Mar for ever; the daily run retried a series without a creator every day |
| D99 | A Worker takes at most the balance | A Worker's payment on a job can't exceed what the job still owes, so no client credit is made from the field; Managers and owners are unchanged | Latent: a Worker could record any amount on an assigned job |
| D100 | Service worker caches | Two caches (ADR 0010): a small versioned `shell-<hash>` for the shell, icons and manifest, and a stable `assets` cache for hashed `/assets/*` files. An install adds only the missing files and activation drops what the build no longer lists, so a deploy downloads only what changed. The precache holds the entry graph, the signed-in layout, the Today screen, the snapshot view, the stylesheet and the Cyrillic and Latin fonts; every other hashed file is cached when first asked for. The Cyrillic and Latin Sofia Sans subsets are preloaded in the shell head. Clerk's Bulgarian translation drops the sections of screens the app never draws (profile, organizations, billing) in the production build. |
| D101 | The money review reads as a review, then a commit | The first button of a money form reads "Прегледай"; after it the same button, in the same place, reads "Запиши 100 €" (refund "Върни 100 €", edit "Запази 120 €") and the details box opens above it, still with "Назад", focus on it and the half-second disable (D87 stays). The toast names what was recorded ("Плащане 100 € записано"). Reviewing a payment edit also lists a changed date, method or note. Elsewhere: "+ Плащане" is tonal when nothing is owed, a bare time in the "+" line ("11:00") is today, or tomorrow once it has passed, and an item's name comes out of the title wherever it sits | UX audit of the job and money flows: the two buttons read alike, the sheet jumped, and "Запазено" said nothing about the amount |
| D102 | Lists, empty and quiet | Empty screens say what is missing and offer one action: Jobs with no job at all says "Още няма записи" (the "+" is in the nav on every width, so no button); Clients says the same with a "+ {Client}" button, which replaces the header's while the list is empty; Money with nothing in the month and nothing owed or held shows one note (with "+ Разход" when Costs is on) under the month bar instead of five zeros; search with no result offers "+ {Client}" that opens the form with the typed words as the name, or as the phone when they read as one. Today's phone empty state loses its "+ {Job}" (the nav has it; the wide Today never had one), which refines D84. A job row shows its one date (late or due) and puts the next appointment on its own labelled line. Overdue reminders sit first in Today's late section, and `reminder_late` reads "Закъснява" like a late job. Settings lists its sections under three headings (the business, how it works, data). The fields preview shows in full on a phone and scrolls away with the page instead of being pinned. The Jobs table uses short dates (`formatDayShort`) and a dash for a zero price, paid or balance. Controls under 44 px grow to 44 px below `lg` (tab triggers and the sheet's close button get an invisible hit area) | Each was a rough edge in the UX audit of the empty, desk and dark screens |
| D103 | Settling stays open after anonymize | `getSettlingClient` refuses only a merged client; `payments.refund` and `payments.addFromClient` accept an anonymized one, because anonymize keeps jobs and money and the owner must still be able to take back or take in what is already on those records. Every path that creates a new record on a client (job, item, reminder, file, edit, merge target) keeps `getLiveClient`. A series on an anonymized client ends (its `nextRepeatOn` is cleared by anonymize and by the run); on a merged client it carries on with the survivor. | Review fixes: refund after anonymize and series on dead clients |
| D104 | One vendor chunk, one move flow | The production client build puts the libraries every start loads (React, Clerk, Convex, TanStack's router and query, sonner, the phone metadata for `min`, the Base UI parts of the first screen) in a `vendor` chunk of its own, so an app-code change keeps its hash and the service worker (D100) doesn't download it again; lazy libraries (satori, the spreadsheet and CSV readers, the zip writer, the full phone metadata) stay in their own chunks. Moving a job and saying so (the move, the reminder rule's offer, the toast with Undo) is one hook used by the board and the job page. The board's cancel question keeps the job's id and re-reads the card when answered; Undo out of Done closes the rule offer. A query that takes the clock keeps its last result while only `now` moves on, and a move updates every cached board | A copied flow had drifted between the two screens; the clock tick flashed skeletons and could drop a drag; the entry chunk changed on every deploy |
| D105 | Exact job counts, kept by the ledger | `jobCounts` holds, per business, the jobs in each stage group and in each stage, and, per member with assigned jobs, their jobs in each stage group. Counts are changed in `insertJob` and `patchJob` (`convex/lib/jobIndex.ts`), so every stage move, cancel, regroup and merge keeps them, and are deleted with the business (account deletion, seed reset). The Jobs tabs, the board's column totals and the Stages screen read them: exact, with no "100+" (`totalCapped` and `BOARD_COUNT_CAP` are gone), and `jobs.list` reads only the open tab's rows. One small row per business means jobs changing in the same business in the same moment retry one another; at this scale that is cheap. `counts:backfill` rebuilds every count from the jobs, and is safe to run twice and while the app is in use. **It runs on every production deploy**: `vercel.json` calls `scripts/vercel-build.sh`, which runs `npx convex deploy --cmd 'pnpm build' --preview-run 'seed:preview'` and, when `VERCEL_ENV` is `production`, `npx convex run counts:backfill '{}' --prod` after the push (`convex deploy` has no post-push function for production, only `--preview-run`, which runs once on a new preview deployment; seeded jobs go through `insertJob`, so previews need no backfill). A re-run with nothing to fix writes nothing. While a business is rebuilt, a `jobCountRebuilds` row (`runId`, a position `after` in creation order, and the totals so far) takes every change to a job at or before that position as well as the live counts, and its totals replace the live row at the end, so a job changed mid-rebuild is counted once; jobs are paged by `jobs.by_business` (creation order) for that reason. Defence in depth: a business with no `jobCounts` row is "not built", never "empty", so `readJobCounts` recounts it from its jobs (the old way, up to 500 per group) and a job change doesn't make a row of only the changes (only a business's first job does). Skipping the backfill therefore costs a heavier read, not wrong zeros | `jobs.list` read 500 jobs of each group only to count them (stopping at 500), the board stopped at 100, and Stages read up to 1000 per stage Production deploys run it with `onlyMissing` (only businesses never built; a recount under way isn't restarted), and a recount abandoned for an hour is dropped by the next job change. |
| D106 | A Worker's jobs are an index, `jobAssignments` | One row per job and assignee (`jobId`, `membershipId`, `clientId`, the group, the due date and `owes`, copied from the job), kept by `insertJob`, `patchJob` and the money recompute (`owes`). A Worker's list, board, Today, morning summary, clients and offline copy read those rows by member and group (`workerJobsIn` and its siblings in `convex/lib/scope.ts`) instead of scanning up to 4000 of the business's jobs and filtering on `assigneeIds`, and their tab and column counts come from their own `jobCounts` row. Raw writes to `assigneeIds`, `stageId`, `dueDate` and `clientId` of a job are an ESLint error outside the ledger; a client merge moves jobs with the ledger's `moveJobsToClient`, which moves the assignment rows with them and recomputes no money. Search still filtered the search index's first hits, since that index can't be limited to a member (D109 fixes it). The same backfill rebuilds the rows and drops those left without a job | The Level 2 plan in D89's note: Convex can't index an array, so a Worker's job beyond the first 500 or 4000 of a big business was invisible |
| D107 | Toasts take the bottom nav's place | On a phone a toast sits in the bottom nav's slot (`--toast-bottom`, 0.875 rem above the bottom edge) instead of above it, and the nav fades out while it shows (so the raised "+" never peeks over it), so it covers no page button: the job page's "+ Плащане" and the client page's "Плащане" sit just above the nav and were hidden for the toast's seconds. The nav is covered meanwhile, which holds no action the person needs in those seconds, and Undo stays at the thumb. Errors (`toastError`) go to the top on a phone, because they show while a sheet is open and its Save sits at the bottom; from `lg` everything stays 1.5 rem from the bottom. Sonner's `mobileOffset` applies only up to 600 px and `offset` above, so a top error between 601 px and `lg` gets a header-safe `offset.top` (`calc(4rem + env(safe-area-inset-top))`, in `src/lib/toast-layout.ts` with the phone query that `toastError` shares) instead of sitting over the header's switcher. D82's bottom position stays (the top covered the header's search and switcher) | The "Плащане 200 € записано" and "Преместено в … · Върни" toasts covered the main button on the job page for about 4 s at 390×844 |
| D108 | The CSP is enforced | `Content-Security-Policy` replaces the report-only header (D91), one policy for every response, so no second header. A production build behind a header-adding proxy was driven in a real browser with violations logged (`securitypolicyviolation`): sign-in page, email code, Google redirect, setup, Today, Jobs, a job, a payment, the summary sheet, a photo upload and view, the logo, import preview, export zip, offline view and the service worker, plus Clerk's sign-up Cloudflare Turnstile widget. Two additions were needed, both for satori's layout engine in the job summary: `'wasm-unsafe-eval'` in `script-src` (compiles WebAssembly only; `eval` stays blocked) and `data:` in `connect-src` (it reads its wasm from a data URL, which no network can see). Turnstile needed nothing more (`script-src` and `frame-src` for `challenges.cloudflare.com` were there). Clerk Protect's `*.protect.clerk.com` was left out then and added by D157. Vercel's preview toolbar (`vercel.live`) is blocked on previews, by design. `vite preview` doesn't send the header on the static shell, so the service worker's cached shell has none locally; Vercel's headers route covers every path (checked on production for `/_shell.html`). The Clerk host is no longer hard-coded: see D111 | Report-only showed nothing blocked from our own code, but a browser tool that bypasses CSP and the unproven summary sheet made enforcing blind risky; the sheet did break (wasm) until the two sources were added `blob:` is also in `connect-src`, so the page can read back the blobs it made itself (the E2E check reads the summary PNG's bytes this way). |
| D109 | A Worker's job search is an index on their rows | `jobAssignments` carries a copy of the job's `searchText` and a search index on it (`searchField: 'searchText'`, `filterFields: ['membershipId']`), so a Worker's search asks for their own rows only and no longer takes the business's first 64 hits and drops the ones that aren't theirs. `syncAssignments` copies the text with the other fields (a row whose text differs is rewritten even when the rest matches), and every path that rewrites a job's text goes through the ledger's `setJobSearchText`: a client rename, a merge, an anonymize, a field's rebuild and `search:rebuildAll`. The field is optional in the schema until existing rows have been filled (`counts:backfill` fills it, and so does `counts:fillAssignmentSearch`, a one-time fill run by hand once per deployment, not by the deploy: new and changed rows get the text from `syncAssignments`). A Worker's clients are found through the clients of their matching jobs, besides the clients index's first 64 hits. Their clients and items beyond those hits are matched in memory over their most recent assignment rows (D113) | A Worker's own job could be missed in a business with many matches; a search index can't filter on an array, but it can on one member |
| D110 | "Late" is one count | `lateJobCount(arranged, today)` (shared/today.ts) is the number of distinct jobs that are late by `isJobLate`, whether Today lists them under overdue or under a visit (a late job with a visit today is listed once, under the visit). The wide Today's "Закъснели" tile and the morning summary's overdue count both use it, so the push and the tile agree; the summary's overdue is 0 when the member turned overdue off. Section counts on Today still count the rows in their lists | The tile read 0 while a late job showed under today's visits, because `arrangeToday` takes it out of the overdue list The wide Today's late section lists these same jobs (`lateJobs`), also one shown in the schedule beside it, so the tile, the section's count and its rows agree. |
| D111 | The CSP's Clerk host comes from the publishable key | `build/content-security-policy.ts` decodes `VITE_CLERK_PUBLISHABLE_KEY` (`pk_test_` or `pk_live_` plus the base64 of `<frontend-api-host>$`) and `vite.config.ts` puts `https://<host>` in `script-src`, `connect-src`, `frame-src` and `img-src`, read with Vite's `loadEnv` so it works from `.env.local` and from Vercel's build env. A key that doesn't decode to a plain dotted host name (anything that could add a source or a directive) is ignored. With no usable key the policy falls back to `https://*.clerk.accounts.dev` (local tests); `img.clerk.com` and `clerk-telemetry.com` are fixed (`challenges.cloudflare.com`, for the embedded sign-up's Turnstile, went with the embedded sign-in, D126). Checked with a production build: the built routeRules and `vite preview` send the host the dev key decodes to | A hard-coded host meant the launch (D50) would block Clerk until someone remembered to edit the policy; the key is already the one setting that changes at launch. A preview or production build with a different instance's key gets that instance's host A Vercel build whose key gives no host fails, rather than fall back and block sign-in. |
| D112 | A start that never finishes shows the saved copy | The cold-start offline check reads only `navigator.onLine` (ADR 0010). A phone with a weak signal or Wi-Fi without internet reports online, Clerk's script never loads and the signed-in layout showed its spinner for good (reproduced on a production build with the network cut under an online browser; 40 s and no end). `StartingUp` (`src/components/offline/starting-up.tsx`) replaces the layout's spinner: after 8 s it shows the last saved copy read-only (the same view as the offline start, with its "nothing saved" message when there is no copy), and every 10 s it asks `<convex url>/version` (no-cors, opaque answer is enough), since no `online` event comes. The 8 s are counted from the first mount in the page load (the layout shows `StartingUp` at three steps). When the server answers, the real start gets 5 s to finish (then `StartingUp` unmounts and nothing reloads), and then the page reloads, at most once in 2 minutes (a `sessionStorage` stamp); within 2 minutes of a reload, or when storage can't be read, a bar over the copy offers "Връзката е налична · Презареди" instead, so a slow link can't loop. If the app starts in time, nothing changes | The offline view is for the basement; a weak-signal start is the likelier basement than airplane mode. Slow but working starts longer than 8 s flash the copy, then the app replaces it on its own Once the app is up (`StartedUp`), the wait starts afresh, so a later sign-in in the same page load doesn't show a saved copy at once. |
| D113 | A Worker's search over their recent rows, matched like the index | Beyond the business-wide indexes' first 64 hits (checked with `seesItem` / `seesClient`), a Worker's clients and items are matched in memory over their most recent `WORKER_RECENT` (200) assignment rows (`workerRecentAssignments`: open groups first, then Done and Cancelled latest due first), the items from `jobItems` of those jobs (at most 25 links a job, 500 items in all). The two sources are unioned and deduplicated, then capped like everyone's results. The match is `keysMatch(query, searchText)` (shared/search.ts): the query folded as `foldQuery` folds it before `withSearchIndex`, the stored keys not folded again, every term but the last a whole key and the last the start of a key, so it agrees with Convex search for clients (name, phone, address) and items. A search reads a bounded number of rows however many old jobs a Worker has; a match only on a job older than the rows read is found only if the index's first hits hold it, or a matching job does for its client | The first version read every assignment row (up to 4000), a `jobItems` query per job and every item on each keystroke, and used a prefix-on-every-term matcher that disagreed with the index |
| D114 | A theme switch, per device | Settings → Изглед (`/settings/theme`, under "Данни и профил") offers Светъл, Тъмен and Като устройството. The choice is stored in `localStorage` (`onova.theme`, none for the system), so it is per device and every member, Workers too, can set it. `src/lib/theme.ts` holds the `<head>` script of D55, which now reads the choice before the first paint and follows a change of it (this tab or another) as well as the system's; the toasts take the same choice. This refines D55's "no in-app switch" | The owner asked for it (9 Oct 2026). A per-device choice needs no server change and paints before React loads |
| D115 | One calm look: spruce on mineral, Onest | The owner picked prototype C ("Едно по едно", one thing at a time) of three redesign prototypes, with B's stage track and A's live line (10 Oct 2026). Tokens in `src/styles.css`: spruce `--primary` is the one action colour, a cool mineral `--canvas`, lichen `--accent` for "now" and selected, a green-grey ink, garnet `--destructive` and ochre `--soon` only as small text and dots; a matching dark set. Onest (Cyrillic-first, variable) replaces Sofia Sans in the UI; the job summary image keeps its Sofia Sans files. Surfaces are flat (no shadow; only sheets lift), a Stage shows as a dot and its name (D53's colours, in the dot only), money figures are large, light and in ink with colour only for a loss, and lists no longer rise in on every load: motion only answers an action. The app icon and browser bar take the spruce | The owner wanted it professional and clean, without controls pulling the eye at once |
| D116 | The job page: a stage track and one main action | The stage shows as a track of the business's stages in order (`src/components/job/stage-track.tsx`, prototype B's rail in spruce). Cancelled-group stages are not stops; a cancelled job's track greys out and names its stage and reason. The travelled part and stops are needle green, the current stop is larger, and each label sits under its stop; when labels would collide (measured in the browser), only the current, first and last show, and every stop keeps its dot. A move slides the fill and the marker (300 ms, at once with reduced motion). "Друг етап" keeps its chips and its cancel question (D85–D88), and a Worker sees the track read-only. The page has one solid button (`src/lib/job-actions.ts`): "Напред: <stage>" while there is a next stage and the person may move jobs, else "Плащане" while money is owed, else none; without a solid one, "Плащане" stays as an outline button. On a phone the pair is pinned above the bottom nav (`--job-bar-bottom`), with "Плащане" as a wallet icon with a tooltip; from lg it sits labelled under the money. The money leads with "Остатък" as one light figure, then a needle bar of paid out of the price that grows when a payment lands, then price and paid on one line; costs, profit, credit, write-off and the payments are unchanged, and refund and write-off stay in the "…" menu | Prototypes B and C (D115): the next step is always one button in thumb reach, and the track says where the job is without reading badges |
| D117 | Payments one step at a time | Every payment sheet (job, client, Money) asks one thing per step: how much (prefilled with what is owed and selected, with "Целият остатък" and "Половината"; a client's split under it), how (the last method marked; tapping one moves on), then "Така ли е?", the review of D87 with its 500 ms guard: the amount and method rows step back, the date reads "Днес, 10 октомври" and opens the native picker, then the note with the deposit flag and where the money goes. Three bars and a back control sit at the top, the sheet's title is for screen readers only, each step's question takes focus, and the sheet's height follows the step (at once with reduced motion). Validation is unchanged and runs before the method step | Prototype C: one question per step, and every default a real value |
| D118 | "+" fills its slots while typed | `/new` asks one question ("Какво записваме?") over the line. The line is read as it is typed: a part closed by a comma, semicolon or new line, a paste, or the tapped example is read at once; the rest after a 300 ms pause. Under it, one white surface holds a slot per field: Клиент, the business's Job word (the title), Цена, Капаро or Платено (only when the business takes deposits or the line has one), Срок or Кога, Етап (the first New-group stage unless another is picked, D122) and Повтаряне when the business repeats. An empty slot shows the default the job saves with, as a value in quieter ink: "Без клиент", "Без цена", "Без капаро", "Без срок" or "Без дата". A line that names nobody now saves for No client instead of asking (`clientByDefault` in `shared/new-job-draft.ts`). A slot's first value lifts in (250 ms), a changed value cross-fades (200 ms), nothing moves while it is fixed by hand, and reduced motion turns both off. A known client reads "✓ в списъка" ("по номера" for a phone match). Each slot is one button ("Поправи: …") that opens its fixer in place; focus returns to it on Готово or Enter. While the line is empty, the example under it is a button. On a phone Запази stays pinned at the bottom (with the keyboard up, Enter saves). From lg it is the same column, centred at 40 rem, with Запази under the slots | Prototype A's live breakdown (D115). The read-back read as a form after the fact, and empty fields hid what would be saved |
| D119 | Today is one queue | `todayQueue` (shared/today.ts) lays Today's arranged lists out as one queue: today's visits by time, late reminders, overdue jobs, jobs due soon, the other reminders, then done but unpaid. The first entry is the next visit today that isn't over (done, past its end, or an hour past its start when it has no end; an all-day visit lasts the day), else the first entry that isn't a visit, else the earliest past visit; a visit with no job stays off. Today shows one line ("За действие: N", or that nothing waits), the first entry in one lichen "Сега" block, the rest under "После" in one white surface with a dot per reason (late garnet, soon ochre, unpaid spruce, visit ink), and the coming visits under "Предстоят". The wide Today drops its four tiles: the same queue on the left, with one quiet line for the month's money (managers only), and the schedule on the right; its "После" leaves visits to the schedule | Prototype C: Today answers "what do I do now?" first. The tiles asked four questions at once |
| D120 | A tapped row's title grows into the job page | A job row and Today's "Сега" block open the job with a View Transition (`viewTransition` on the link). Only the tapped row's title gets the shared name (`markJobTitle`, src/lib/morph.ts), so two elements never share it; the job page's heading carries it. The page underneath cross-fades in 180 ms (its own fade-in steps aside while a transition runs), the bottom nav stays put, and the title keeps its proportions as it grows (320 ms). A browser without the API, or with reduced motion, just opens the page | Prototype C's one memorable motion. It shows where the page came from |
| D121 | Cancelling asks why | The cancel question, on the job page ("Друг етап") and on the board (drag or menu), now holds "Причина (по желание)": a box and four usual reasons as chips ("Отказа се", "Скъпо", "Няма отговор", "Записано два пъти"). A chip fills the box and a second tap empties it; anything else is typed. It can stay empty. On the board the dialog opens with focus in the box, where Enter does nothing, so a second Enter after the menu can't move the job. The reason goes to `jobs.changeStage` (`cancelReason`) or `jobs.cancel` (`reason`), which already kept it (the design doc: a turned-down quote goes to Cancelled "with an optional reason"); the job page shows it under the stage and the history keeps it (`src/components/job/cancel-reason.tsx`) | The design doc gives Cancelled an optional reason, and the server stored one, but no screen asked for it |
| D122 | "+" can start a job in any stage but Cancelled | The Етап slot on `/new` is a button like the other slots: it opens the business's stages as chips with their group dot, and a tap picks one and closes them. The first New-group stage stays the default, in quieter ink; a picked one reads in full ink. `newJob.save` takes an optional `stageId` (refused for a Cancelled-group stage or another business's stage), and "Запиши като готово" still wins with the first Done stage; it is hidden once a Done stage is picked. The form sends `stageId` only when it differs from the default | Work is often entered after it has started ("в процес") or when it is already done, and the read-only slot made that two steps |
| D123 | The summary image speaks Onest | The job summary PNG (`src/lib/job-summary.ts`) uses Onest 400 and 600 as static WOFF files in `public/fonts/` (satori reads no WOFF2 or variable fonts; `@fontsource/onest` 5.3.1, OFL), in place of Sofia Sans 400 and 700, and the app's ink, slate, spruce and mist as hex | After D115 the image a client receives was the only place still in the old font and blue |
| D124 | Deleting a business takes its name, typed | The owner asked for a way to delete a business, hard to do by accident (11 Oct 2026). Settings → Бизнес ends with a section only the Owner sees: what goes (every record, payment, cost and file; the team loses it too), a link to export first, and "Изтрий бизнеса…", which opens a box for the business's name. "Изтрий завинаги" works only once the name is typed (`namesMatch` in shared/business.ts: case and spacing aside, Latin look-alikes don't count), and `businesses.remove` checks it again. The mutation removes every membership at once, so nobody can open it from that moment, and moves whoever had it open to their next business; a person left with none gets a new one, which opens setup. The data then goes in batches through `account.deleteStep` (a `deletionJobs` row with no `userId`, so the person stays). Nothing is logged: the history goes with the business | The design doc only had deleting the whole account, which also deletes the person; a test or a closed business stayed in the switcher for good |
| D125 | A month calendar on Today | The owner asked to extend Today: its schedule ("График", "Предстоят" on the phone) shows only the next seven days, and a calendar helps plan further ahead (11 Oct 2026). Today now ends with "Календар": one month from Monday (`monthGrid`, shared/calendar.ts), with arrows for the month before and after and "Към днес". Each day carries up to three dots: its visits (the grey of Today's visit dot), open jobs due (soon colour, red once past) and open reminders (spruce), with a legend that names only what the business has on; the day's button reads them out ("Срещи: 1"). A tapped day lists them under the month with the same rows as Today (a job visited that day isn't listed again as due), and offers "+ <Job>" from today on, for Managers: `/new?date=` starts the line's date at that day (`startFixes`), a visit for one-visit work and the due date for work in stages, until the line names its own date; saving or closing comes back to the job's day. The month and day live in Today's URL (`?month=&day=`), so a job opened from it comes back to the same day; arrow keys move the day. `calendar.month` reads the month's visits (a stretch from up to 31 days before reaches into it, on every day it covers, `spanDays`), the New and In-progress jobs due in it and its open reminders, with a Worker's scope as on Today (D89); a module that is off shows nothing of its own. On a wide screen it sits under the schedule; the phone has it under "Предстоят", and also under the empty state, since a quiet week can still have work later. Not the Level 2 Calendar (by person and resource, drag to reschedule): this is Level 1 planning | Seven days ahead was all Today could show; an appointment next month or a due date in December was only found on its job |
| D126 | Sign-in moves to the shared Акаунт | The owner decided to move onto the shared онова за Акаунт (HayGrouve/onova-za#33): Вход on `onovaza.com/vhod`, no Clerk UI here, `customJwt` with users by Clerk subject and `azp` bound on production, Изтрий данните in place of deleting the account, and the host `klientite.onovaza.com`. ADR 0012 records it and supersedes ADR 0003; the design doc's Data row now names Изтрий данните. Code follows in HayGrouve/onova-za-klientite#46's issues; D50, Q24 and "Next" item 3 are rewritten after the cutover | One Акаунт for every онова за project (hub ADR 0001); deleting the Clerk user here would delete the person everywhere |
| D127 | The start page is open to search, with a way back to the hub | The owner approved the онова за family's Round 3 spec (14 Dec 2026): every app links back to onovaza.com and carries the same head tags. `robots.txt` now allows `/` only (`Allow: /$`, then `Disallow: /`), where it had disallowed everything; every other path is the signed-in app. The prerendered shell's head has the title "Онова за клиентите: клиенти, поръчки и пари" (the hub's SEO title), the hub's description, `og:site_name` "онова за", `og:url` and a canonical link to `https://klientite.onovaza.com/`; the shell is the same HTML for every path, so the other paths carry them too, harmless while they stay out of search. No `og:image`: the app has none. The start page keeps that title once it loads. "Още онова за… на onovaza.com" (`HubLink`, in `legal-links.tsx`) sits under the legal links on the start page and in Settings (phone list and wide sidebar), a plain link in the same tab | The start page was hidden on purpose while the hub's project page was the only public entry; the family now wants each app's own page found and each app to lead back to the others |
| D128 | Unsaved work holds the app's own reload | The reload after 15 s of a hanging connection (ADR 0010) waits while a form has unsaved changes, a photo is uploading, an import has a file open or a change is on its way (`src/lib/reload-hold.ts`). Forms behind a guard report through it, the others through `useUnsaved`, and `runChange` holds while it runs. Meanwhile `ReloadNotice` shows "Презареди" in the shell, on the full-screen flows and inside the sheets, which cover the page. When nothing is unsaved any more the page reloads by itself, and when the connection returns the notice goes. A new form must report too | The reload is there for a known Convex hang, but on a weak signal it also took what was being typed |
| D129 | A form doesn't save over a newer version | The job, lines and client forms send the values they opened with (`opened`, optional, so an older tab still saves as before). `refuseOverNewer` (convex/lib/newerVersion.ts) refuses the save with `record.changed` when one of those values has changed since to something the form would erase. Only what the form edits is compared: a payment, a cost or a new stage on the job is no reason to refuse. Nothing typed is lost: the form shows what changed elsewhere, as soon as the page hears of it, and "Зареди новото" takes only those fields (`takeNewer`, shared/newer-version.ts), or the whole list of lines. Items, appointments and Settings still save the last write | These forms send every field, so one left open on a second device put old values back, and the history couldn't say what was lost |
| D130 | Anonymizing takes the address off the jobs too | `clientsAdmin.anonymize` clears the address on the client's jobs, whatever it was changed to since it was copied (D3), and rebuilds their search text, so neither the job, the search nor the offline copy holds it. The question before it says so, and that the jobs' own notes, fields and photos stay. Clients anonymized before this keep the address on their jobs until `npx convex run clientsAdmin:clearAnonymizedAddresses '{}' --prod` is run once by hand, with the owner's OK; no deploy runs it | Q11 lists the address under what goes, and the copy on each job was missed |
| D131 | The nightly repeat run finishes, and doesn't replay missed dates | `repeat.run` goes on batch by batch (50 jobs, by a cursor over `by_next_repeat`) until every due series of every business has been through, the same night. A series left behind gets one next job, on its first date from that day on, keeping its weekday or day of the month (`firstRepeatFrom`, shared/repeat.ts); the dates it missed get no job. The Job page shows the same date. The first run of this version does the same for the series it finds already late: one job each, dated that day or later | The run stopped after 50 jobs for all businesses together, and a late series caught up one interval a day, so one business could hold up the others for weeks. Creating every missed job at once would fill the lists with work that never happened |
| D132 | A long list of closed jobs keeps the latest | `jobs.list` and the board read Done and Cancelled from `by_business_group_done`, latest first, and a Worker's closed jobs are cut the same way. A Cancelled job keeps no date of its own there, so the last cancelled are picked from four times as many of the last added, so past 500 the ones left out are the oldest. The note under the list then reads "Последните 500 от 510". Open work is still cut by due date, undated and soonest first | Done was read by due date, undated first, so past 500 finished jobs the newest were the ones missing |
| D133 | More clients than a list holds | The clients list, "+", the pickers and the offline copy load the first 2,000 clients by name (`CLIENT_LIST_MAX`) and are searched in the browser, as before. A business with more also asks the server for what is typed: `clients.search` for the list and the pickers, `newJob.findClients` for the words of the "+" line that could name a client, asked again before saving. A client picked by hand stays, whatever the answer says, and saves without asking; one added by hand is looked up by name first, and when somebody of that name is found who wasn't there to choose from, nothing is saved and the picker opens on them. While a save is on its way the line and the slots can't be changed, so what is saved is what is shown. Otherwise "+" saves only what was on the screen: when the answer reads the line differently (a client found, or a second one of that name), nothing is saved, the slot shows it and the person saves again; when there is no answer, nothing is saved either. The import asks which names without a phone are already there, in any spelling (`import.existingNames`). The list says it is cut. The offline copy always has the clients of the jobs it keeps. | Past 2,000 the last names of the alphabet were in no list, with no note, and "+" took them for new clients. Searching in the browser stays for everyone else: it answers letter by letter. A typo ("Иван Петрв?") is still only compared with the loaded clients, because the search index matches whole words and their beginnings. |
| D134 | A deleted Акаунт isn't started over by an open page | The `user.deleted` webhook adds a `webhookEvents` row of its own for the Clerk subject (`deleted:<subject>` as its `eventId`), also when this app didn't know it, and `users.ensureCurrent` refuses that subject with `auth.deleted`. The page wipes its offline copy, says the Акаунт is deleted and offers Изход. Изтрий данните and the erase by hand keep no such row. It goes with the row after 30 days | The token outlives the Акаунт for a while, and the open page used to make a new user row and an empty business at once. Clerk never gives a deleted user's id to anyone else, so the refusal can't lock out a new sign-up. The row uses the fields the table already had: a new field would make Convex refuse the older schema when a release is rolled back. |
| D135 | The start page has its text in the HTML | The build's last step (`scripts/start-page.mjs`) writes `index.html`: the shell with the app's name and one line in it, which Vercel serves for `/` only. The app takes the text away once it knows who is there, and before it shows anything to press, whichever of Clerk and the app's scripts loads first (`removeStartText`). The empty shell still answers every other path, and the service worker. `robots.txt` also allows `/assets/`, `/favicon.ico` and `/icon.svg` (adds to D127) | A crawler that doesn't run the app, or may not fetch its scripts, saw an empty page. Signed in with the worker installed, `/` is the empty shell as before, so nobody sees the text flash on each start. |
| D136 | A merged client can still be edited | `clients.update` takes as many phones and as long a note as the client already has, if that is over the usual 5 phones and 5,000 characters (`roomOn`). It can't grow further, and once it is under the limit the limit holds again | A merge joins both clients' phones and notes, and the next edit of anything was refused with no word about why. |
| D137 | Photo isn't offered as a type for a new field | The type picker in Settings leaves out `photo`; a field that already has the type keeps it and shows it. The design now has seven types; the server still knows the eighth, for the fields that have it | No form shows a photo field yet, so a new one looked broken. Photos go in a record's files. |
| D138 | The export is read in pages | `dataExport.page` gives 250 rows of one table at a time (or 4 MB) and says where the next page starts; the browser puts them together (`readExport`) and builds the same zip as before. `dataExport.all` stays for an app still open from before. Replaces the one query of D46 | One answer holds at most 8,192 rows of a table. The history reaches that at about 1,100 jobs, and the owner then couldn't take their data out at all. A record changed while the pages are read can show its state from either moment. |
| D139 | Limits of one free account | One account holds at most 1 GB of files, 20,000 clients and 50,000 jobs (`shared/limits.ts`), counted over every business its Owner has; a Manager adds to the Owner's account, not to their own. Only adding stops: whatever is there, also past a limit, opens and changes as before. Files are checked in `files.generateUploadUrl` (nothing left at all) and `files.save` (this file; a logo no bigger than the one it replaces always goes, so an Owner with a logo gets an upload address also in a full account, and a file that won't fit is refused by the gallery before it is sent), clients in `createClient` and, once per batch, `import.clients` (people adding clients during a large import can make a batch fail; the screen starts with few rows at a time, sends fewer once that happens and sends the batch again, and no row goes in twice, since a batch that fails has added nothing), jobs in `createJob`. A repeating job with no room keeps its place and is tried again every night. Nothing is counted at that moment: jobs come from `jobCounts` (D105), files from `businesses.storageBytes`, clients from a new derived row, `clientCounts`, which counts every record but No client, also merged and anonymized ones. Each adding mutation reads the rows of all the account's businesses and writes one, so two at once can't both take the last place. `limits.room` tells the screens what is left, so "+", the new client form and the import say it before anything is filled in, and Settings → Данни shows the Owner what is used. A business from before the counts is counted by `limits:recount`, which the production deploy runs with `onlyMissing` after `counts:backfill`; failing that, its first new client starts the count. Until it is counted, one with over 1,000 clients counts as about 1,000. The upload limit of D90 is per user, not per member | The free limits the design left for later, set by the owner far above what one person's work fills. The account is the Owner because businesses are free to add (D90), so a limit per business is no limit. Counting 20,000 clients on every new one would be too slow |
| D140 | A long history on the client page | `clients.get` gives a Manager the newest 200 jobs, with every older one that still owes, the newest 200 payments and the newest 50 events, and says when there are more (`moreJobs`, `morePayments`). "Покажи по-стари" under either list reads `clients.olderJobs` or `clients.olderPayments` in pages, as many as it takes for something new to show. The refund form lists the paid ones among the loaded jobs and has the same button, so every paid job can be refunded from there too. They start from the newest row again and the page joins them by id, because what it opened with moves with every new payment. A payment from a client with no split given looks for open jobs the same way. A Worker's page still reads all the client's jobs to find theirs. With [ADR 0013](./adr/0013-client-credit-moves-by-the-difference.md) a client's history has no length at which the page or a payment stops working | The page read every job, payment and event of the client, and stopped opening at about 8,300 payments. The built-in "Без клиент", with every walk-in, gets there first |
| D141 | Stopping a repeat ends the whole series | "Спри повтарянето" follows the series from the open job to its last one and stops it there, from whichever of its jobs it is pressed; the job it was pressed on gets the history line. The last job alone says whether a series goes on: `jobs.get` hands that to the page of an older job (`series`), which shows it and, once stopped, a link to the last one, where it can be turned on again. A series is followed for at most 520 jobs (ten years of weekly ones); past that the stop fails instead of saying it worked, and a page reads at most 100. The next visit ends on the same number of days later and at the same Sofia clock time, not after the same number of hours (`repeatVisit`). The next job takes only the items its client still has, and a reminder on a job whose item has moved to another client is saved without the item | Only the open job was stopped, so with a next job already there the series went on after the app said it had stopped. A two-day visit became three days over a clock change. An item that was sold came back on its old owner's next job, and the reminder rule could not save |
| D142 | A new version stays out of the way | "Има нова версия" stands under the header, in the page, with "Обнови" and a close button, and not in a sheet; it was a toast without an end, which by D107 kept the phone's nav hidden. The saved copy has it under its header too, and where neither is up (the start page, the spinner, the error screens) the root shows it over the empty top of the screen (`FallbackReloadNotice`), so a version that can't start still offers the one that fixes it. Short toasts keep D107. The page reloads only when one worker replaces another (a first visit doesn't), and through the same hold as D128: a tab with something unsaved offers "Презареди" and reloads by itself once nothing is. A page whose script is gone after a deploy says it didn't load, and "Опитай отново" lets the waiting version take over, or looks for one for up to 10 s, then reloads once. The worker asks past the browser's cache for an asset that came back as HTML, so a rollback isn't stuck on it. A page that fails shows its error inside the shell (`defaultErrorComponent`) and trying again asks for its data anew; the shell's own errors go to the root screen, whose "Опитай отново", like the one for a profile that didn't load, also takes the newest version. The worker's version covers the response headers, the CSP among them | After a deploy the nav was gone until the person updated, updating in one tab dropped what was typed in another, and an old page could not be opened at all |
| D143 | One question on every way out, and focus on the new page | Every sheet with a form asks the same question when it is closed (a tap outside, Esc) and when the page under it is left (the phone's Back, a link) or the tab closes: `FormSheet`, which `BottomSheet` is built on, listens to `useUnsaved`, so a form in a new sheet is guarded by reporting as D128 asks. A change of the address's search alone doesn't ask, since the sheet stays; a save closes without asking, and one that lands while the question is open goes on by itself. However many guards a page has, one way out asks once. A form's own way out ("Не сега" on the rule's offer, a payment edit's cancel) is an answer and doesn't ask. Switching the business and adding one ask before anything is switched or created (`askThenLeave` in `src/hooks/use-discard-guard.tsx`). The reason in the question before cancelling a job and an import with a file open joined later (D153). Ctrl+K does nothing while a dialog or menu is open, like "N" (D79), but still opens search from a field on the page. Uploads and the export say at once that there is no connection. After a page opens, focus goes to its `<main>`, named by the page's heading, once that heading is there (`useFocusOnNavigation`, two seconds at most), without moving the scroll; not on the first load, when only the search changed, when the page or the person took the focus meanwhile, or when the link used is still on the page (the settings menu on a wide screen) | The phone's Back dropped what was typed in a sheet, and after opening a row focus fell to `<body>`, so a screen reader said nothing |
| D144 | A visit over several days is on Today on each of them | A visit that started earlier and lasts into the day is one of the day's visits (`isVisitOn`, shared/today.ts), in Today, the wide schedule, the morning summary and the offline copy, which now carries each visit's end. It counts for its whole last day, over or not, as a visit that started that day does: one that ended at 00:30 is there that day, one that ended at midnight sharp isn't, though the calendar still marks that day. Its row says the day it started ("вчера, 14:00"), as in the calendar, and it is "Сега" until its end (D119). Reads go back 31 days, as the calendar's do (`LONGEST_STRETCH_DAYS`), so each member's morning summary is now a mutation of its own (`push.sendSummary`): all the due ones in one could pass Convex's limit on reads, and then nobody got theirs. The offline Today also follows D61 (a late job with a visit is listed once, a finished job's visits not at all), says when there is nothing, and Back returns to the tab the record was opened from | On its second day a two-day installation was in the calendar only: Today and the morning summary were silent about it |
| D145 | Search and import read what people type | The last word of a query is read both ways when it ends in -er, -ur or -yr: as typed, since it may go on ("гардер" → Гардероб), and with the ending fold of D60 ("Peter" → Петър). Only such a query costs a second search; the clients list and "+" put the whole word first, then what goes on as typed. The stored keys stay as they were, so nothing is re-keyed. A phone is found however it is grouped, with 00 for +, or with the 0 of "+359 (0)888"; what may be a date, hours, a size or a price matches no more phones than before. The import knows more headers (also typed in Latin, or with one Latin letter in them), leaves a client's or company's code or ЕИК column alone, lets a header learned now take only what the ones known before left ("Наименование" of the goods never takes the client's place), and reads several phones from one cell when every digit in it belongs to a whole number; any other cell goes to the note as before. A column that only names the kind of another ("E-mail 1 - Label" in Google's contact export, "Имейл 1 - Етикет" in Bulgarian) never takes its place: the e-mail comes from "E-mail 1 - Value" | Audit: "гардер" found nothing, a number typed with dashes made a second client, and "Моб. тел." and two numbers in a cell were skipped |
| D146 | A bad list address opens the default list, and names and contrast that axe finds | `validateSearch` sets a value it doesn't know to undefined instead of leaving it out, on every page with a search, so the page opens as without it and the address loses it (`src/router.test.ts`). A control that shows a value is named by its hidden verb and all it shows ("Смени бизнеса: Мебели Стоянов", "Поправи: Цена 120 €"), with no `aria-label` over it. Idle tabs and hidden preview parts are plain `muted-foreground`, on a track of at most 5% ink; no colour token changed. A preview's strip takes the keyboard focus only while it scrolls | The router lays the checked search over the raw one, so `/jobs?group=yy` replaced the app with an error. A name without the visible text can't be asked for by voice, and 5% is the most ink that keeps muted text at 4.5:1 |
| D147 | Known vulnerabilities, and the message plugin from the lockfile | The smallest bumps that clear `pnpm audit --prod`: `papaparse` 5.7.2, `vite` 8.3.8, an override for `ws` 8.23 under `convex` (its first fixed release, 1.51.2, is left for an upgrade of its own), `shadcn` 4.22.0 (`zod` 3 came only from it), `semver` in the lockfile. Fixed releases of what the dev tools bring (`undici`, `systeminformation`, `@hono/node-server` and others) came along; two moderate `minimatch` advisories stay under the ESLint plugin. `satori` stays at 0.32.0 (D43), so its advisory (GHSA-wx4j-mvgx-mqwp) stays on the list: 0.33.5 needs `hb.wasm`, and the job summary fails with it; 0.67.1 doesn't, but cuts off the amounts on the right. What a person types reaches satori only as text, which it draws as paths. `@inlang/plugin-message-format` is an exact dev dependency that `project.inlang/settings.json` loads from `node_modules`; Knip can't see that file, so `knip.json` ignores the package | Paraglide fetched the plugin's newest 4.x from jsDelivr at every compile, and with the CDN down made an app with no text and still said it compiled |
| D148 | What the "+" line takes for money and time | A bare number at the end of the title is the price ("монтаж 40", "шкаф 300, доставка, 30") unless an amount alone in its part of the line is larger ("шкаф 60, 250"), or the number can't be a price: it follows ет., ап., бл., вх. or №. Whichever loses stays in the title. A year still reads as a price ("кухня 1950, доставка, 30" is 1950 €), but next to a car it doesn't (D149). "1.200" and "1,200" are thousands; a comma with a space after it always separates, and so does one between what is more likely two numbers ("шкаф 60,250", "950,300 капаро"). "14.30" is an hour only right after a day's name ("утре 14.30") or with "в", "от" or "ч" after a day, otherwise money; after a weekday, a number that can be a date is the date ("петък 23.10"). "не е платено", "неплатено" and the like record no payment and leave the title, unless they say more ("клиентът не е платил", "ще бъде платено"). An amount next to one is the price only when the line has no other money; else it is what remains, and stays in the title. No typed number is dropped | The line recorded unpaid work as paid, priced a job by its floor, and read 1,200 € as 1 €. |
| D149 | The numbers of a car in the "+" line are not its price | Two kinds, and both stay in the title. (1) A model or a year right after a make or a model's name ("БМВ 320", "Мерцедес C 220", "Опел Астра 2008") gives way to any other amount that can be a price: one of 10 € or more, or with a currency. Only numbers the make really has count (`shared/car-numbers.ts`), so "преглед БМВ 40, 25" is still 40 €; round hundreds don't ("Мерцедес 300"), as they are as often a price. "БМВ 320 120" is the model and 120 €. (2) What the car has run: in a line about a car (a make, a plate, or work such as масло, филтър, накладки, гуми), a bare whole number from 10,000 up gives way the same way, whichever is first or larger, and from 100,000 up it is never the price. With a currency it always is. A model or a year with no other amount still reads as the price ("ремонт БМВ 320"), and so does a number under 100,000 ("БМВ 320, 15000"). Where one of the two gave way, a bare number under 10 does too ("БМВ 320, гуми, 4, 400" and "Голф 5, ангренаж 450, 210000" are 400 € and 450 €). A line that says nothing of a car reads as before ("къща 120, 150000" is 150,000 €) | "БМВ 320, 120" was 320 €, and "смяна масло 80, 156000" was 156,000 €. A general rule can't tell "кухня 1950, доставка, 30" from "Астра 2008, 30", so the line has to say it is about a car |
| D150 | A new price takes from the write-off first | When the price of a job with a write-off changes (typed or from its lines), the write-off is cut to what the new price still leaves unpaid, or goes when that is nothing; `patchJob` does it, in the same mutation, and the history says how much was returned ("Върнато отписване: 200 €"). So the balance stops at zero, and only money really paid above the price takes it below, which shows as overpaid. A higher price leaves the write-off alone and the difference is owed. A balance that went below zero before this rule stays as it is until that job's price changes, or its write-off is undone; nothing goes over the stored jobs | Lowering the price after a write-off counted the same money as given up twice |
| D151 | Anonymizing clears the text of the client's reminders | `clientsAdmin.anonymize` replaces the text of every reminder of the client (open or closed; on the client, their jobs or their items) with "Изтрит текст", and in the history of those reminders too. The dates and links stay, so an open one still comes up. It can't be undone, and the question before it says so. Clients anonymized before this keep the texts until `npx convex run clientsAdmin:clearAnonymizedReminders '{}' --prod` is run once by hand, with the owner's OK; no deploy runs it | People write a name and a phone there ("Обади се на Мария, 0888…"), and Q11 didn't list reminders |
| D152 | Cancelling a repeating job asks about its series | When the job is in a series that goes on (`jobs.repeats`), the cancel question, on the job page and on the board, also asks "Записът се повтаря. Какво отказваш?": "Само този", which is chosen, or "И следващите". The first leaves the series as it was: the next job still comes on its date. The second ends it as "Спри повтарянето" does (D141), in the same mutation as the cancel (`endSeries`); jobs already made stay. The toast then says the repeating stopped, and its Undo brings back both the stage and the series (`resumeSeries`) | A cancelled job went on making new ones, and nothing said so |
| D153 | A typed cancel reason and an open import aren't lost | While a reason is typed, leaving the page, folding "Друг етап" and Esc on the board ask the same question as D143 (`CancelReasonField` is guarded by `usePageGuard`; what closes the question goes through `askThenLeave`). "Назад" is an answer and doesn't ask. Picking another Cancelled stage keeps the reason, and a move that fails brings the question back with it. Leaving an import with a file open asks in its own words, on both steps; a running import goes on without the page, so then nothing asks, but the app's own reload waits. The chosen columns are kept on the way back from the preview | D143 left these two out |
| D154 | The offline copy belongs to one sign-in | Signing out on the hub ends the session for every onovaza.com app, but this one's IndexedDB can't be reached from there. So the copy keeps the `__client_uat` cookies it was saved under (Clerk's moment of the last sign-in, which its server writes on `.onovaza.com` and sets to `0` on sign-out), and a start without a connection compares them. No cookie that stands for a sign-in: the copy is wiped. Another value: it isn't shown, until that person's own copy replaces it. One of the two cookies gone while the other matches: it opens, they expire on their own. When the same person signs in again, their copy goes on under the new sign-in as soon as the app opens online. A copy from before this change opens while any sign-in is there. Clerk renews the cookies for ten years each time the app opens online; Safari may cut that to seven days, and with it Clerk's own session cookie, so a phone that hasn't opened the app online for that long has to sign in again anyway, and the copy goes too. |
| D155 | A date is between 1900 and 2100 | Two digits typed for the year into a date field give `0026-10-20`, a real day but never the one meant. `isValidDate` takes 1.1.1900 to 31.12.2100, for payments and every other date, so the server refuses the rest, and `Input` puts the same bounds on every date field, so the browser names the field first. A record that already holds such a date still opens; saving it asks for a real one. |
| D156 | A stage's jobs move a page at a time | Regrouping or deleting a stage changed all its jobs in one mutation, and about 600 jobs already make more reads than Convex allows one (4,096). They now go 50 at a time (`convex/lib/stageMove.ts`): the first page in the mutation itself, so a stage with few jobs changes at once as before, the rest from the scheduler. `stages.moving` stays on the stage until the last page. A page is done whole or not at all, and what is left is told from the jobs, so a run that stopped goes on from there with `stages.resumeMove` ("Продължи преместването", shown to the owner after a minute without a page); a new run id stops the old one. A regrouped stage has its new group from the start, so a job that enters it meanwhile is right already. A stage being deleted takes no more jobs, doesn't count as the one its group must keep, and is deleted, with its history event, only when the page that finds it empty runs. Until then it can't be changed again, nor the stage its jobs go to deleted. Settings says so on the stage, and Работа and Пари say that their counts and sums aren't final yet. |
| D157 | The CSP lets Clerk's bot protection load | The production instance loads Clerk Protect, so `https://*.protect.clerk.com` is in `script-src` and `frame-src`, and with any port in `connect-src`, as [Clerk's CSP guide](https://clerk.com/docs/guides/secure/best-practices/csp-headers) lists it. Nothing else changed (D108) |
| D158 | The push contact is the app's address | Push services see `VAPID_SUBJECT` as whom to reach about our pushes. It is `https://klientite.onovaza.com`, where the operator's contacts are, not a person's e-mail. [RFC 8292](https://www.rfc-editor.org/rfc/rfc8292#section-2.1) takes an `https:` or `mailto:` address, `web-push` accepts both, and [Apple](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers) refuses only a subject that is neither. Subscriptions don't depend on it, so nobody has to turn notifications on again |
| D159 | Backups by hand, checked as they are made | `pnpm backup` exports production with its files to a dated zip outside the repo and reads it back to the end: the zip is whole, every table of the schema is there, every line is a document, every photo has its checksum. `pnpm backup:check` does the same for an older one, and [backup.md](./backup.md) has the steps back. A file that fails is kept under a name ending in -FAILED. Only the owner runs them. The zip is read from its own list of files, one at a time, with Node alone (`scripts/read-zip.mjs`), so its size doesn't matter |
| D160 | The line around a field is 3:1 | `--input` is now a line that stands out from the field and from what is around it, on the canvas, a card and a sheet, in both themes (WCAG 1.4.11), just over 3:1 so the forms stay calm; `src/styles.test.ts` measures it from the tokens. The old shade is `--input-soft`, for fills and for what a word already names: chips, outline buttons, the stage track. A switch that is off takes the new one, since its track is all that shows it |

## Spikes

Risky bits to try early, in a throwaway branch or the first PR that can reach them:

1. **Milestone 1:** SPA mode with Clerk (`@clerk/tanstack-react-start`, else `@clerk/react`), and the service worker shell opening offline locally.
2. **First preview after Vercel is linked:**
   - `curl -I` on `/sw.js`, `/_shell.html` and the manifest, which must not be cached for a year;
   - the preview's Convex deployment region, which must contain `.eu-west-1.`.
3. **Milestone 8:** a real push to an installed iPhone app and to Android Chrome. Resubscribing when a subscription disappears.
4. **Milestone 9:** satori → canvas → PNG on iOS Safari, and sharing to Viber on both platforms.
5. **Milestone 10:** an airplane-mode cold start on both platforms, and reconnecting across a token refresh.

## Done, next, open

- **Done:**
  - milestones 0–10, merged to `main` on 7 Oct 2026 (#13, #16–#25). What each one built is in its PR;
  - Q19–Q22;
  - Vercel project `onova-za-klientite`, linked to the GitHub repo. A merge to `main` deploys production, and every PR gets a preview with its own Convex preview deployment (ADR 0004, D50);
  - the Convex production deployment `ideal-shepherd-123` in `aws-eu-west-1`, and the first production deploy, then at https://onova-za-klientite.vercel.app (D50);
  - the CI `e2e` job's GitHub secrets, pointed at the dev deployment and the "онова за" app's development instance.
  - a visual pass: cards on a tinted page, section icons, light motion, tooltips and money hints (D52).
  - a friction pass from simulated use (#31): live Settings previews and about 60 fixes found by simulated users on phone and desk, confirmed by a second round (D57–D84). After it merges, production needs `npx convex run search:rebuildAll '{}' --prod` once (D60).
  - a Web Interface Guidelines pass (Vercel's checklist): every one-tap delete or cancel now asks first (`ConfirmAction`), forms and sheets with a form warn before unsaved changes are lost, Save stays enabled and points at the field that is wrong, keyboard and screen-reader fixes (stage picker and refund source as toggle groups, focus rings, live regions, decorative icons hidden), long user text wraps, sheets don't scroll the page behind, and placeholders, units and error messages follow the copy rules.
  - a simpler-pages pass: detail pages open on their main actions with the rest folded under "Още", the stage offers one step forward, and money and cancelling ask once before they count (D85–D88).
  - an architecture pass: the stage group rules (open, late, owed, entering a group) in `shared/stages.ts`; every money write through `convex/lib/ledger.ts`, enforced by ESLint (ADR 0008, amended); the "+" line's rules in `shared/new-job-draft.ts`; one `get` and one sheet per detail page; every change through `runChange` (offline guard and error message); error codes and Activity types typed end to end; the jobs filter's address, the month check and the viewer's role shared. It fixed late marks on the offline view and on job and item reminders, the board's instant move of a Cancelled job to Done, two codes with no message, merged and anonymized clients shown as "Промяна", and the board's owing filter missing older Done jobs; the board now announces moves with Undo.
  - a Worker read scope: a Worker reads only their own jobs and what hangs on them, with no business money (D89). This was the first step before Level 2.
  - a refine pass (security, integrity, performance and UX audits, D90–D104): rate limits and a storage cap, a CSP (report-only first, enforced by D108), push cleanup on sign-out and per-device retries; no deleting a refunded payment, no writes to merged or anonymized clients, anonymize reaching the history and merged records, strict money and quantity parsing, the morning summary counting Today's lists, monthly series keeping their day; smaller Convex reads (a one-shot offline snapshot wiped on sign-out, Today's own money query, the board and Settings counts, the device's clock passed to queries); a service worker that re-downloads only changed files, a stable vendor chunk, a smooth board drag and one move-and-announce flow; a clearer money review, calmer job page, real empty states, one date per Today row, grouped Settings and 44 px touch targets.
  - exact job counts and an indexed Worker scope (D105, D106). Every production deploy runs `counts:backfill` itself (D105); a dev deployment needs `npx convex run counts:backfill '{}'` once, and previews are seeded through the ledger.
  - a redesign from three prototypes (the owner picked C, with B's stage track and A's live line, 10 Oct 2026): spruce and mineral with Onest, Today as one queue, the job page's track and one main action, payments one step at a time, "+" filling its slots while typed, and a tapped row's title growing into the job page (D115–D120); then a reason when cancelling, a stage picked in "+" and the summary image in Onest (D121–D123).
  - deleting a business: the Owner types its name (D124).
  - a month calendar on Today, with "+" on a chosen day (D125).
  - the move to the shared Акаунт (#54, 25 Nov 2026): production at https://klientite.onovaza.com on the "онова за" Clerk production instance, the old host redirecting there (D50, ADR 0012).
  - a reliability pass (Dec 2026, D128–D138): unsaved work survives a hung connection and a newer version of the record, the nightly repeat run goes through every series, and long client lists, closed jobs and exports are no longer cut short without a word.
- **Next, with the owner:**
  1. The real-device spikes: push on Android and an installed iPhone app (spike 3), sharing the summary to Viber and contact import (spike 4), an airplane-mode cold start (spike 5).
  2. `VAPID_SUBJECT` on production is set to the app's https address (D158).
  3. Backups: the owner runs `pnpm backup` by hand ([backup.md](./backup.md), D159); automatic ones need Convex Pro (Q21). The launch switch that stood here (an own domain, an own Clerk production instance and Google OAuth client, the `CLERK_SECRET_KEY` removal) was replaced by the move to the shared Акаунт on 25 Nov 2026: production signs in through the "онова за" production instance (`pk_live_`, `clerk.onovaza.com`, which the CSP names), Convex production trusts `https://clerk.onovaza.com`, and there is no `CLERK_SECRET_KEY` anywhere (D50, [ADR 0012](./adr/0012-shared-akaunt.md), [HayGrouve/onova-za#33](https://github.com/HayGrouve/onova-za/issues/33)).
- **Open:**
  - Q23–Q26;
  - the prices (design doc), and the written СУПТО answer before public launch.
