import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
} from '@tanstack/react-router'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { AppProviders } from '#/integrations/providers'
import { loadLastSnapshot } from '#/lib/offline-store'
import type { SavedSnapshot } from '#/lib/offline-store'
import { ErrorView } from '#/components/error-view'
import { FallbackReloadNotice } from '#/components/offline/reload-notice'
import { OfflineStartPage } from '#/components/start-page'
import { ServiceWorkerRegister } from '#/components/service-worker-register'
import { Toaster } from '#/components/ui/sonner'
import { TOAST_MOBILE_OFFSET, TOAST_OFFSET } from '#/lib/toast-layout'
import { removeStartText } from '#/lib/start-text'
import { applyTimingFlag } from '#/lib/timing'
import { THEME_SCRIPT, useTheme } from '#/lib/theme'
import { IconContext } from '@phosphor-icons/react'
import type { IconProps } from '@phosphor-icons/react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { m } from '#/paraglide/messages.js'
import appCss from '../styles.css?url'
// The two Onest subsets every screen uses. Vite hashes the file by its
// content, so this URL is the one the stylesheet's @font-face points at.
import cyrillicFont from '@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2?url'
import latinFont from '@fontsource-variable/onest/files/onest-latin-wght-normal.woff2?url'

/** The app's public address: the start page, the one page search may show. */
const SITE_URL = 'https://klientite.onovaza.com/'

// Icons are decoration: the text or aria-label next to them says what they
// mean, so screen readers skip them. An icon can opt back in with its own prop.
const ICONS: IconProps = { 'aria-hidden': true }

// Only a cold start without signal needs it, so it stays out of the main bundle.
const OfflineApp = lazy(() =>
  import('#/components/offline/offline-app').then((module) => ({
    default: module.OfflineApp,
  })),
)

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1, viewport-fit=cover',
      },
      { title: m.meta_title() },
      { name: 'description', content: m.meta_description() },
      // The prerendered shell is the same HTML for every path, and only `/`
      // is open to search (robots.txt), so the shell names `/` as the page.
      { property: 'og:type', content: 'website' },
      { property: 'og:site_name', content: m.family_name() },
      { property: 'og:locale', content: 'bg_BG' },
      { property: 'og:title', content: m.meta_title() },
      { property: 'og:description', content: m.meta_description() },
      { property: 'og:url', content: SITE_URL },
      { name: 'theme-color', content: '#1e4a3d' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-title', content: m.app_short_name() },
    ],
    links: [
      { rel: 'canonical', href: SITE_URL },
      { rel: 'stylesheet', href: appCss },
      // Fonts need crossorigin even from the same origin, or the preload is
      // not reused by the @font-face request.
      ...[cyrillicFont, latinFont].map((href) => ({
        rel: 'preload',
        as: 'font',
        type: 'font/woff2',
        crossOrigin: 'anonymous' as const,
        href,
      })),
      { rel: 'manifest', href: '/manifest.webmanifest' },
      { rel: 'icon', href: '/favicon.ico', sizes: 'any' },
      { rel: 'icon', href: '/icon.svg', type: 'image/svg+xml' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
    ],
    scripts: [{ children: THEME_SCRIPT }],
  }),
  component: RootLayout,
  shellComponent: RootDocument,
  errorComponent: RootError,
})

function RootLayout() {
  // The SPA shell is prerendered without a browser, so nothing renders until
  // mounted: the first client render then matches it (no hydration error).
  const [mode, setMode] = useState<'pending' | 'online' | 'offline'>('pending')
  const [saved, setSaved] = useState<SavedSnapshot | null | undefined>(
    undefined,
  )
  useEffect(() => {
    applyTimingFlag(window.location.search)
    // A cold start with no signal shows the last snapshot read-only (ADR 0010).
    if (navigator.onLine) {
      setMode('online')
      return
    }
    setMode('offline')
    removeStartText()
    void loadLastSnapshot().then(setSaved)
    const reload = () => window.location.reload()
    window.addEventListener('online', reload)
    return () => window.removeEventListener('online', reload)
  }, [])
  if (mode === 'pending') return null
  if (mode === 'offline') {
    if (saved === undefined) return null
    // Nothing saved on this device: the start page, since Clerk can't load
    // offline to say who this is.
    if (saved === null) return <OfflineStartPage />
    return (
      <Suspense fallback={null}>
        <OfflineApp saved={saved} />
      </Suspense>
    )
  }
  return (
    <AppProviders>
      <Outlet />
    </AppProviders>
  )
}

function RootError({ error }: ErrorComponentProps) {
  useEffect(removeStartText, [])
  return <ErrorView error={error} root />
}

function RootDocument({ children }: { children: React.ReactNode }) {
  const theme = useTheme()
  return (
    // The theme script sets the class before React loads.
    <html lang="bg" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <IconContext.Provider value={ICONS}>
          <FallbackReloadNotice />
          {children}
        </IconContext.Provider>
        {/* On a phone a toast takes the bottom nav's place while it shows
            (--toast-bottom), where the thumb is: it covers no page button and
            never the header's search and business switcher. Errors go to the
            top instead (toastError). */}
        <Toaster
          position="bottom-center"
          containerAriaLabel={m.toast_region()}
          offset={TOAST_OFFSET}
          mobileOffset={TOAST_MOBILE_OFFSET}
          theme={theme}
        />
        <ServiceWorkerRegister />
        <Scripts />
      </body>
    </html>
  )
}
