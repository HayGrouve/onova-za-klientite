# Improvement plan (audit of 26 Dec 2026, at 185b36f)

Impact and effort go from 1 to 5. Every finding was reproduced (**ran**) or followed through the code to a wrong result (**traced**). SHIP items are ordered by impact against effort. Each one is one PR.

## Baseline

| Check | Result |
| --- | --- |
| Format, lint, typecheck, knip, icons, build | pass |
| Tests | 1,554 in 108 files, all pass |
| Client bundle | 196 files, 2.89 MB raw, 1.05 MB gzip; vendor chunk 211 KB gzip |
| Lighthouse `/`, mobile (local build, sign-in stubbed) | performance 84, accessibility 100, best practices 100, SEO 100; LCP 3.1 s, TBT 400 ms, CLS 0 |
| Lighthouse `/`, desktop | 100 in all four |
| axe on 27 routes, phone and desktop, light and dark | no critical; contrast, `dl` structure, label-in-name and one scroll region (item 7) |
| Known advisories, `pnpm audit --prod` | 6: 1 critical (vite dev server only), 3 high, 2 moderate |

The app was driven in a browser against the repo's own Convex functions and seed data on a local stand-in for the Convex backend, with Clerk stubbed.

## Outcome

All eight items passed an independent review (8 of 10 or more) and went out one at a time.

| # | Item | PR | Grade | Rounds |
| --- | --- | --- | --- | --- |
| 1 | The "+" line | #79 | 8.3 | 2 |
| 2 | Repeat series | #74 | 8.9 | 1 |
| 3 | New version | #77 | 9.3 | 2 |
| 4 | Unsaved work and focus | #81 | 9.5 | 2 |
| 5 | Two-day visits, offline Today | #76 | 9.4 | 2 |
| 6 | Search and import | #78 | 9.1 | 2 |
| 7 | Accessibility, bad addresses | #80 | 9.5 | 1 |
| 8 | Vulnerable packages, message plugin | #75 | 9.1 | 1 |

## SHIP

### 1. "+" line reads money and dates wrongly (impact 5, effort 2, risk low)

`shared/parse-line.ts`, all ran:
- `ремонт, 60, не е платено` records the full 60 € as **paid** (lines 62, 273-297).
- `смяна на брава ет. 3, 450` prices the job at 3 €; `шкаф 60, 250` at 60 € (line 412).
- `кухня, 1,200` is 1 €; `кухня, 3,400, капаро 1,000` is 3 € with a 1 € deposit; `1.200 €` is no price (lines 58, 319).
- `утре 9ч`, `утре в 9 часа`, `20.10.2026 г.`, `до 20.10.` stay in the title and set no date (lines 142-200).

Accept when: each line above reads as a person means it; a segment that is only an amount beats a smaller trailing number in the title (narrowed after review: beating any number read `шкаф 300, доставка, 30` as 30 €, which production reads as 300 €), and any number after an address label; no existing parser test changes its expectation; `маса, 5, 200` (with a space) isn't joined.

### 2. "Спри повтарянето" doesn't stop the series; repeats drift over DST (impact 5, effort 2, risk low)

- `convex/jobs.ts:548` stops only the open job. Once the next job exists the series goes on, though the app says it stopped (ran). Q6: stopping ends the series.
- `convex/lib/repeat.ts:220` copies a visit's length in milliseconds, so an all-day 2-day visit becomes 3 days across a clock change (ran).
- `convex/lib/repeat.ts:183` and `convex/reminders.ts:46`: an item that moved to another client is copied into the old owner's next job, and makes the rule's reminder fail to save (ran).

Accept when: stopping from any job in a series leaves no later job made; all-day and timed visits keep their days and wall-clock end over both clock changes; the next job links only items its client still owns; the rule's reminder saves.

### 3. A new version hides the phone's nav, wipes typed text, or strands a screen (impact 4, effort 2, risk med)

- The update toast never ends and has no close button, and any bottom toast hides the nav (`service-worker-register.tsx:14`, `styles.css:203`) (ran).
- "Обнови" in one tab reloads the others and drops typed text; the first visit ever reloads itself (`service-worker-register.tsx:24`) (ran).
- After a deploy, a screen whose chunk is gone fails and "Опитай отново" can't fix it (ran, simulated deploy).
- One failing query replaces the whole app, nav included; the error screen says the same sentence twice (`router.tsx`, `error-view.tsx`) (ran).
- A change of the CSP alone never reaches installed copies (`build/service-worker.ts:33`) (ran).

Accept when: the nav works while an update waits; no reload on a first visit; a tab with unsaved work isn't reloaded; retry on a missing chunk takes the waiting version; an error on one page keeps the nav; the CSP is part of the worker's version.

### 4. Unsaved work is lost, and focus with it (impact 4, effort 3, risk med)

- Phone Back or Ctrl/⌘K with a dirty sheet leaves the page and drops the text (`use-discard-guard.tsx:18`, `app-shell.tsx`) (ran).
- Switching business drops a half-typed client; a reminder note goes on a tap outside; Settings → Бизнес stays "unsaved" after a trailing space (traced).
- Upload and export hang with no message offline (`file-gallery.tsx:62`, `settings.data.tsx:123`) (traced).
- After opening a row, focus falls to `<body>` and nothing is announced (ran).

Accept when: each of these asks first or says why; a clean sheet and normal navigation never ask; focus lands on the new page's main region without stealing it from an autofocused field or jumping the scroll.

### 5. Day 2 of a two-day visit is on no list (impact 4, effort 2, risk low)

`convex/lib/todayData.ts:58` and `convex/offline.ts:71` keep only visits that start today, so on the second day Today, the morning push and the offline copy are empty while the calendar shows it (ran). The offline Today is also blank with no message when there is nothing, and Back there always goes to Today (traced).

Accept when: a running visit shows on each of its days in Today, the push and the offline copy, once; an all-day visit that ended yesterday doesn't; the offline view has an empty message and Back returns to its tab.

### 6. Search and import miss everyday input (impact 4, effort 2, risk low)

- `гардер` finds nothing though `Гардероб` exists: the ending fold (-er → -ar) also hits a half-typed word (`shared/search.ts:84`) (ran).
- `0888-123-456`, `(0888) 123 456`, `00359888123456` don't find a stored client, so "+" makes a duplicate (`shared/search.ts:275`) (ran).
- Import skips columns named "Телефонен номер", "Моб. тел.", "Наименование", and cells with two phones (`shared/import.ts:206, 329`) (ran).

Accept when: those queries, columns and cells work; stored search keys don't change (no re-key on production).

### 7. Accessibility and a crashing address (impact 3, effort 2, risk low)

- `/jobs?group=yy` replaces the app with an error (ran).
- Text under 4.5:1: jobs tabs 3.87, view switch 4.46, settings previews 3.01-4.02; the client page's `dl` is malformed; accessible names that leave out the visible text; a scroll region without keyboard access; the toast region is named in English; the person/company choice is called "Име" (axe, ran).

Accept when: axe finds none of these on the same 27 routes, in light and dark, and a bad list address opens the default list.

### 8. Vulnerable packages, and a build that runs unpinned code from a CDN (impact 3, effort 2, risk low)

- `papaparse` 5.7.0 (high: CSV parsing, reached by Import), `ws` (high), `satori` (moderate), `semver`, `zod`, `vite` dev server (critical, dev only).
- `project.inlang/settings.json` loads `@inlang/plugin-message-format@4` from jsDelivr at every build. The version floats, and when the CDN is unreachable the build makes an app with **no text** and still says it compiled (ran).

Accept when: `pnpm audit --prod` is clean or what is left is explained; no major upgrade; the plugin comes from the lockfile and the output of `pnpm i18n` is byte-identical; the summary image looks the same.

## DEFER

| # | Finding | Impact | Effort | Risk | Why deferred |
| --- | --- | --- | --- | --- | --- |
| D1 | Regrouping or deleting a stage with about 600 jobs always fails: over Convex's limit of 4,096 index ranges (`convex/stages.ts:87, 154`) (ran) | 4 | 3 | med | Needs batches and probably a "moving" marker in the schema |
| D2 | Anonymizing leaves the client's reminders, with name and phone in the note (`convex/clientsAdmin.ts:233`) (ran) | 4 | 1 | med | Erases data for good, and Q11 doesn't list reminders. Owner's decision |
| D3 | Lowering a price after a write-off leaves a balance below zero (`convex/lib/recompute.ts:33`) (ran) | 2 | 2 | med | Changes the payments ledger |
| D4 | Dates such as `0026-10-20` are accepted for payments (`shared/dates.ts:83`) (ran) | 2 | 1 | low | Changes what a payment accepts |
| D5 | Cancelling a repeating job doesn't end the series | 3 | 1 | low | Product decision: ask in the cancel sheet? |
| D6 | One-tap prefilled messages (on my way, tomorrow's visit, balance due) | 4 | 2 | low | New feature; wording is the owner's, Viber needs a real phone |
| D7 | Duplicate a job; add a visit to the phone's calendar; totals for a year | 3 | 2 | low | New features the final design doesn't have |
| D8 | "Contacted via Viber" log: in the design, table exists, never built | 2 | 2 | low | Pairs with D6 |
| D9 | Borders of inputs are 1.26-1.55:1 against WCAG's 3:1 | 2 | 1 | low | Changes the look of every form |
| D10 | No share image for `/`; the installed app is locked to portrait | 2 | 1 | low | Needs an image; D127 decided the head tags |
| D11 | The start page preloads 282 KB gzip for one button | 2 | 3 | med | Splits the vendor chunk that D104 decided |
| D12 | Major upgrades: eslint 10, paraglide 3, `@types/node` 26 | 1 | 3 | med | Major versions |
| D13 | Backups, a real `VAPID_SUBJECT`, error tracking | 4 | 1 | low | Owner's accounts and choices (Q21, Q26) |
| D14 | The production CSP blocks Clerk's bot protection script (`cdn.protect.clerk.com`), with console errors on every load (ran) | 3 | 1 | low | Security headers and sign-in are the owner's |
| D15 | `satori` stays at 0.32.0 with a moderate advisory; 0.33.5 breaks the summary image, 0.67.1 cuts off the amounts (ran) | 2 | 2 | med | Needs the image laid out again (D147) |
| D16 | In "+", `утре 12.50` reads as an hour, which a business that works in stages never sees | 2 | 2 | low | The parser doesn't know how the business works |
| D17 | Google's contact export: `E-mail 1 - Label` takes the e-mail column from `E-mail 1 - Value` (ran) | 2 | 1 | low | Found during the review of item 6 |

## Rollback

A merge to `main` deploys production. No item changes the schema or stored data, so going back is a revert PR of that merge, or Vercel's Instant Rollback for the app alone.
