// The last step of the build: `index.html`, the shell with the start page's
// heading and line in it, for `/` only (D135). The shell itself is one empty
// page for every path and for the offline copy, so it stays as it is. Vercel
// serves a static file before the app's server, so `/` gets this one.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const escapeHtml = (text) =>
  text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`)

/**
 * The shell with the start text first in its body. `src/lib/start-text.ts`
 * finds it by its id and takes it away once the app knows who is there. React
 * skips what it doesn't know in the body, so the page still hydrates. The
 * layout is the start page's own (`StartLayout`), so the two look alike.
 */
export function startPageHtml(shell, { name, line }) {
  const parts = shell.split('<body>')
  if (parts.length !== 2) {
    throw new Error('Start page: the shell has no single <body> to write in.')
  }
  const text = [
    '<main id="start-text" class="fixed inset-0 z-10 bg-canvas">',
    '<div class="mx-auto flex h-full w-full max-w-md flex-col items-center justify-center gap-6 px-6 text-center">',
    '<img src="/icon.svg" alt="" width="72" height="72" class="size-18 rounded-2xl shadow-lg shadow-primary/25">',
    '<div class="flex flex-col gap-2">',
    `<h1 class="text-3xl font-semibold tracking-tight text-balance">${escapeHtml(name)}</h1>`,
    `<p class="text-pretty text-muted-foreground">${escapeHtml(line)}</p>`,
    '</div></div></main>',
  ].join('')
  return `${parts[0]}<body>${text}${parts[1]}`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..')
  const site = join(root, '.vercel', 'output', 'static')
  const messages = JSON.parse(
    readFileSync(join(root, 'messages', 'bg.json'), 'utf8'),
  )
  writeFileSync(
    join(site, 'index.html'),
    startPageHtml(readFileSync(join(site, '_shell.html'), 'utf8'), {
      name: messages.app_name,
      line: messages.app_description,
    }),
  )
  console.log('Start page written')
}
