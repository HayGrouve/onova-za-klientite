// The "+" line's read-back: what a parsed line, the person's fixes and where
// "+" was opened from make of a new job, and the arguments it is saved with.
// The form only renders this; every rule about the new job lives here.
import { foldName } from './import'
import { matchItem } from './line-items'
import { moneyInputText, parseMoney } from './money'
import { parseLine } from './parse-line'
import type { ParseContext, ParsedDate, ParsedLine } from './parse-line'
import type { ClientCandidate } from './search'
import type { JobFlow } from './stages'

/** Who the job is for, as picked or read from the line. */
export type ClientChoice =
  | { kind: 'existing'; id: string; name: string }
  | { kind: 'contact'; name: string; phone?: string }
  | { kind: 'new'; name: string; phone?: string }
  | { kind: 'none' }

/** A client's item as "+" gets it: the folded words (model, plate) are what a word of the line is matched to. */
export type ItemRef = {
  id: string
  clientId: string
  name: string
  keys: string
}

/** A hand fix, and the line it was made on. */
type Fix<T> = { value: T; line: string }

/**
 * The fixes made by hand. A fix holds until the line is changed to say
 * something else for that field: the line it was made on and the line now are
 * both read with the loaded clients, so a client looked up since then (D133)
 * never undoes one.
 */
export type DraftFixes = {
  /** `start`: not a pick, but the client "+" was opened from. */
  client?: Fix<ClientChoice | null> & {
    start?: true
    /** For one to be added: the clients of that name the person had to choose from. */
    namesakes?: string[]
  }
  title?: Fix<string>
  price?: Fix<string>
  received?: Fix<string>
  date?: Fix<ParsedDate | null>
  items?: Fix<string[]> & { clientId: string | null }
}

export type DraftStart = {
  client: { id: string; name: string }
  item?: { id: string; name: string }
}

export type DraftContext = ParseContext & {
  /** The clients without the looked-up ones, when there are any of those. */
  listed?: ClientCandidate[]
  items: ItemRef[]
  /** Where "+" was opened: a client, or an item and its client. */
  start?: DraftStart
  /** The business asks for a deposit on every new job (setup). */
  depositsOnNewJob: boolean
}

/** Another client the line could mean, one tap away. */
export type ClientAlternative = {
  choice: ClientChoice
  /** How the button reads: the name, "Create <name>", or "<name>?" for a near miss. */
  as: 'name' | 'create' | 'similar'
  name: string
}

const same = (one: unknown, other: unknown) =>
  JSON.stringify(one) === JSON.stringify(other)

/** The clients with the name of one that is about to be added. */
function namesakes(choice: ClientChoice | null, clients: ClientCandidate[]) {
  if (choice?.kind !== 'new' && choice?.kind !== 'contact') return []
  const name = foldName(choice.name)
  return clients.filter((client) => foldName(client.name) === name)
}

/**
 * The fixes "+" opens with: the starting client stands in for the empty
 * line's "no client", and a day picked on the calendar for its "no date"
 * (D125). Either gives way once the line names its own.
 */
export function startFixes(start?: DraftStart, date?: string): DraftFixes {
  return {
    ...(start && {
      client: {
        value: { kind: 'existing', ...start.client },
        line: '',
        start: true,
      },
    }),
    ...(date && { date: { value: { date }, line: '' } }),
  }
}

const capitalize = (text: string) =>
  text.charAt(0).toLocaleUpperCase('bg') + text.slice(1)

export function readDraft(line: string, fixes: DraftFixes, ctx: DraftContext) {
  const parsed = parseLine(line, ctx)
  const { listed = ctx.clients } = ctx
  const readings = new Map<string, ParsedLine>()
  /** A line as the loaded clients alone read it. */
  const reading = (text: string) => {
    const known =
      readings.get(text) ?? parseLine(text, { ...ctx, clients: listed })
    readings.set(text, known)
    return known
  }
  /** The fix, while the line says the same for its field as when it was made. */
  const held = <T>(
    fix: Fix<T> | undefined,
    field: (of: ParsedLine) => unknown,
  ) =>
    fix &&
    (fix.line === line || same(field(reading(fix.line)), field(reading(line))))
      ? fix.value
      : undefined

  const nameOf = (id: string) =>
    ctx.clients.find((item) => item.id === id)?.name ?? ''
  const existing = (candidate: ClientCandidate): ClientChoice => ({
    kind: 'existing',
    id: candidate.id,
    name: candidate.name,
  })

  const parsedClient: ClientChoice | null = !parsed.client
    ? null
    : parsed.client.kind === 'existing'
      ? {
          kind: 'existing',
          id: parsed.client.id,
          name: nameOf(parsed.client.id),
        }
      : parsed.client
  // The client "+" was opened from gives way to whoever the line names, looked
  // up or not (D125); one picked by hand gives way to nobody but the person.
  const clientFix = fixes.client?.start
    ? parsed.client === null
      ? fixes.client.value
      : undefined
    : held(fixes.client, (of) => of.client)
  const clientByHand = clientFix !== undefined && !fixes.client?.start
  const picked = clientFix === undefined ? parsedClient : clientFix
  // A line that names nobody is for the built-in No client (D118): the
  // read-back shows it as the value it is, and the job saves with it.
  const client: ClientChoice = picked ?? { kind: 'none' }

  const priceOf = (of: ParsedLine) =>
    of.priceCents ?? of.service?.priceCents ?? null
  const priceFromLine = priceOf(parsed)
  const priceFix = held(fixes.price, priceOf)
  const priceCents =
    priceFix === undefined ? priceFromLine : parseMoney(priceFix)

  // Money received now is a deposit (labelled) or a plain payment (no label).
  // "Paid" with no amount means the whole price.
  const isPayment = parsed.depositCents === null && parsed.paid !== null
  const receivedFromLine =
    parsed.depositCents ??
    (parsed.paid ? (parsed.paid.cents ?? priceCents) : null)
  const receivedFix = held(fixes.received, (of) => [of.depositCents, of.paid])
  const receivedCents =
    receivedFix === undefined ? receivedFromLine : parseMoney(receivedFix)

  const dateFix = held(fixes.date, (of) => of.date)
  const date = dateFix === undefined ? parsed.date : dateFix

  // An item belongs to one client, so fixing the client to another unlinks it.
  const linkedItem =
    ctx.start && client.kind === 'existing' && client.id === ctx.start.client.id
      ? ctx.start.item
      : undefined
  // The client's items: one a word of the line names is picked, the rest are one tap away.
  const clientItems =
    client.kind === 'existing'
      ? ctx.items.filter((item) => item.clientId === client.id)
      : []
  const itemMatch = matchItem(parsed.title, clientItems)
  const clientId = client.kind === 'existing' ? client.id : null
  const itemsFix =
    fixes.items?.clientId === clientId
      ? held(fixes.items, (of) => matchItem(of.title, clientItems)?.id)
      : undefined
  // Started from an item, that item is picked until the line names another.
  const startItems = linkedItem ? [linkedItem.id] : []
  const itemIds = clientItems.length
    ? (itemsFix ?? (itemMatch ? [itemMatch.id] : startItems))
    : startItems

  // The item's word leaves the title only while its item is picked.
  const title =
    held(fixes.title, (of) => of.title) ??
    (itemMatch && itemIds.includes(itemMatch.id)
      ? itemMatch.title
      : parsed.title)

  // Other clients the line could mean: several matches, a phone that is
  // somebody else's, or a new name a typo from a client.
  const alternatives: ClientAlternative[] =
    parsed.candidates.length > 1
      ? parsed.candidates.map((candidate) => ({
          choice: existing(candidate),
          as: 'name',
          name: candidate.name,
        }))
      : parsed.typedName && parsed.phoneOwner
        ? [
            {
              choice: existing(parsed.phoneOwner),
              as: 'name',
              name: parsed.phoneOwner.name,
            },
            {
              choice: {
                kind: 'new',
                name: parsed.typedName,
                phone: parsed.phone ?? undefined,
              },
              as: 'create',
              name: parsed.typedName,
            },
          ]
        : parsed.client?.kind === 'new' && parsed.similar.length
          ? [
              ...parsed.similar.map((candidate): ClientAlternative => ({
                choice: existing(candidate),
                as: 'similar',
                name: candidate.name,
              })),
              {
                choice: {
                  kind: 'new',
                  name: parsed.client.name,
                  phone: parsed.client.phone,
                },
                as: 'create',
                name: parsed.client.name,
              },
            ]
          : []

  return {
    /** What the line itself says, before any fix. */
    parsed,
    client,
    /** Picked by the person: nothing read or looked up replaces it. */
    clientByHand,
    /** Added by hand knowing that these have the same name. */
    namesakesSeen: (clientByHand && fixes.client?.namesakes) || [],
    /** Nobody was named or picked, so the job is for No client. */
    clientByDefault: picked === null,
    /** Where the client came from, for its badge. */
    clientSource:
      client.kind === 'existing'
        ? parsed.phoneOwner?.id === client.id
          ? ('phone' as const)
          : ('existing' as const)
        : client.kind,
    /** The phone under the name: the stored one, or the one typed for a new client. */
    phone:
      client.kind === 'existing'
        ? ctx.clients.find((item) => item.id === client.id)?.phones.at(0)
        : client.kind === 'new' || client.kind === 'contact'
          ? client.phone
          : undefined,
    alternatives,
    title,
    priceCents,
    priceText: priceFix ?? moneyInputText(priceFromLine),
    /** The price came from a service named in the line, not typed. */
    priceFromService:
      priceFix === undefined &&
      parsed.priceCents === null &&
      parsed.service !== null,
    isPayment,
    receivedCents,
    receivedText: receivedFix ?? moneyInputText(receivedFromLine),
    showReceived:
      ctx.depositsOnNewJob ||
      parsed.depositCents !== null ||
      parsed.paid !== null ||
      receivedCents !== null,
    /** A payment that covers the whole price can save the job as Done. */
    coversPrice:
      isPayment &&
      receivedCents !== null &&
      receivedCents > 0 &&
      priceCents !== null &&
      priceCents > 0 &&
      receivedCents >= priceCents,
    date,
    linkedItem,
    clientItems,
    itemIds,
    missing: { title: title.trim() === '' },
    /** The fixes with one more made by hand. */
    fix: {
      client: (value: ClientChoice | null): DraftFixes => ({
        ...fixes,
        client: {
          value,
          line,
          namesakes: namesakes(value, ctx.clients).map((client) => client.id),
        },
      }),
      title: (value: string): DraftFixes => ({
        ...fixes,
        title: { value, line },
      }),
      price: (value: string): DraftFixes => ({
        ...fixes,
        price: { value, line },
      }),
      received: (value: string): DraftFixes => ({
        ...fixes,
        received: { value, line },
      }),
      date: (value: ParsedDate | null): DraftFixes => ({
        ...fixes,
        date: { value, line },
      }),
      item: (itemId: string): DraftFixes => ({
        ...fixes,
        items: {
          value: itemIds.includes(itemId)
            ? itemIds.filter((id) => id !== itemId)
            : [...itemIds, itemId],
          line,
          clientId,
        },
      }),
    },
  }
}

export type NewJobDraft = ReturnType<typeof readDraft>

/**
 * Whether two drafts show the same client, job and items, and offer the same
 * other clients. Saving stops when a look-up made them differ (D133): the
 * person has only seen the first one.
 */
export function sameReading(one: NewJobDraft, other: NewJobDraft) {
  const shown = (draft: NewJobDraft) => [
    draft.client,
    draft.alternatives,
    draft.title,
    draft.itemIds,
  ]
  return same(shown(one), shown(other))
}

/**
 * A client with the name of the one being added by hand, whom a look-up found
 * only after that choice was made (D133): the person hasn't had the chance to
 * pick them.
 */
export function unseenNamesake(
  draft: NewJobDraft,
  clients: ClientCandidate[],
): ClientCandidate | undefined {
  if (!draft.clientByHand) return undefined
  return namesakes(draft.client, clients).find(
    (client) => !draft.namesakesSeen.includes(client.id),
  )
}

/**
 * The arguments `newJob.save` takes for a draft, or null while the title is
 * missing. The date is an appointment for one-visit work and a
 * due date for work in stages; a deposit is labelled, a payment isn't.
 */
export function saveArgs(
  draft: NewJobDraft,
  options: {
    flow: JobFlow
    received: { date: string; method: 'cash' | 'bank' | 'card' | 'other' }
    depositLabel: string
    done: boolean
    /** A stage picked by hand (D122). Saving as Done takes the first Done stage instead. */
    stageId?: string
    repeat?: { every: number; unit: 'week' | 'month' }
  },
) {
  const { client, date } = draft
  if (draft.missing.title) return null
  const single = options.flow === 'single'
  return {
    client:
      client.kind === 'existing'
        ? { kind: 'existing' as const, clientId: client.id }
        : client.kind === 'none'
          ? { kind: 'none' as const }
          : { kind: 'new' as const, name: client.name, phone: client.phone },
    title: capitalize(draft.title.trim()),
    typedPriceCents: draft.priceCents ?? undefined,
    deposit:
      draft.receivedCents !== null && draft.receivedCents > 0
        ? {
            amountCents: draft.receivedCents,
            ...options.received,
            label: draft.isPayment ? undefined : options.depositLabel,
          }
        : undefined,
    when: single && date ? date : undefined,
    dueDate: !single && date ? date.date : undefined,
    itemIds: draft.itemIds.length ? draft.itemIds : undefined,
    stageId: options.done ? undefined : options.stageId,
    done: options.done || undefined,
    repeat: options.repeat,
  }
}
