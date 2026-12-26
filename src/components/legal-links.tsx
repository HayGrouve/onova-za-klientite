import { m } from '#/paraglide/messages.js'
import { cn } from 'cn'

/** The hub's legal pages, this app's own sections on them (ADR 0012). */
export const LEGAL_URLS = {
  privacy: 'https://onovaza.com/poveritelnost#klientite',
  terms: 'https://onovaza.com/usloviya#klientite',
  processing: 'https://onovaza.com/obrabotvane-na-danni',
} as const

/** The hub's front page, with every onova za project. */
const HUB_URL = 'https://onovaza.com/'

const LINK_CLASS =
  'inline-flex min-h-11 items-center underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * Privacy, terms and the data processing terms, as a quiet row of links. A
 * landmark of its own, unless it is `nested` in another menu: Settings' menu
 * and the Data page beside it both show the links.
 */
export function LegalLinks({
  nested = false,
  className,
}: {
  nested?: boolean
  className?: string
}) {
  const links = [
    [LEGAL_URLS.privacy, m.legal_privacy()],
    [LEGAL_URLS.terms, m.legal_terms()],
    [LEGAL_URLS.processing, m.legal_processing()],
  ] as const
  const list = (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
      {links.map(([href, label]) => (
        <li key={href}>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={LINK_CLASS}
          >
            {label}
          </a>
        </li>
      ))}
    </ul>
  )
  return nested ? (
    <div className={className}>{list}</div>
  ) : (
    <nav aria-label={m.legal_label()} className={className}>
      {list}
    </nav>
  )
}

/**
 * The way back to the hub and the other onova za apps, as quiet as the legal
 * links. A plain link in the same tab: the hub is the family's home, not a
 * side page.
 */
export function HubLink({ className }: { className?: string }) {
  return (
    <p className={cn('text-sm text-muted-foreground', className)}>
      <a href={HUB_URL} className={LINK_CLASS}>
        {m.hub_link()}
      </a>
    </p>
  )
}
