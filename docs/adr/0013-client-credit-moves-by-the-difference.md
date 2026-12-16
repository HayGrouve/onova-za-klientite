# ADR 0013: A client's credit moves by the difference

**Status:** Accepted. Replaces the part of [ADR 0008](./0008-derived-money-is-cached-transactionally.md) about `clients.creditCents`; the rest of it stands.

## Context

ADR 0008 recounts every stored total from its sources in the mutation that changed one. For a job or a payment the sources are a few rows. For a client's credit they are all the payments the client ever made, with every split of them, and they only grow. The built-in "Без клиент" collects every walk-in. One Convex transaction may read 32,000 documents, so at about 16,000 payments, each on a job, no further payment could be recorded for that client (measured on a local backend).

## Decision

- A client's credit is the sum, over their payments, of the part that is on no job. Each change in the ledger (`convex/lib/ledger.ts`) knows how much that part moved, and adds it to `clients.creditCents` in the same mutation (`moveCredit` in `convex/lib/credit.ts`). The difference is taken from the rows as they are stored at that moment, not from what the caller read before.
- A merge counts what moves from the rows it moves. The merged client is left with zero.
- Everything else is still recounted: a job's price, paid, costs and balance, and how much of a payment is allocated. Their rows stay few, and a recount puts an old mistake right by itself.
- `credit:check` recounts every client from the payments and allocations and lists the totals that differ. With `{"repair": true}` it also writes the right ones. A client with over 400 payments is recounted in pages. While that runs, a `creditChecks` row holds the position and the sum so far, and a change to a payment already counted is added to it, so both totals are of the same moment. A merge makes the count start over. Only an answer with `done: true` covers everyone. A run that has to stop before, out of time or under payments that never pause, answers `done: false` with what it has so far (`checkedSoFar`, `wrongSoFar`, never `wrong`) and the command that goes on from there, the client it stopped at included.
- Nothing is converted. Until this decision every change recounted the credit in full, so the stored totals are the right ones to go on from.

## Consequences

- Recording, editing or removing a payment reads the same few rows however long the history is. Two changes to one client in the same moment still retry one another, as before, because both write the client.
- A wrong credit no longer puts itself right with the next payment; it stays wrong by the same amount. Three things guard it: only the ledger may write `creditCents` (ESLint), `expectCachesFresh` still recounts every total after the mutation tests, and property tests hold the credit against a full recount through long random histories (added, edited, removed, refunded, spent, merged, sent at the same moment, and changed while a check runs). On a live deployment, `credit:check` answers the question in one command.
- A new kind of change to payments or allocations has to move the credit too. It belongs in the ledger, next to the others.
- Going back to the recount needs no conversion either: the totals mean the same.
- Merging still reads and moves every row of the merged client in one mutation. Using credit reads payments from the oldest until it finds enough.
