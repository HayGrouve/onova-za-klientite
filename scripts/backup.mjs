// Exports the production Convex data, files included, to a folder outside the
// repo, and checks the file (docs/backup.md). It only reads production.
//
//   pnpm backup [folder]      default: $BACKUP_DIR, else ~/onova-backups/klientite
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { report } from './backup-check.mjs'

/** `klientite-2026-12-28-1405.zip`: sorts by date, and two a day differ. */
export function backupName(now) {
  const pad = (n) => String(n).padStart(2, '0')
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
  const time = [now.getHours(), now.getMinutes()]
  return `klientite-${date.map(pad).join('-')}-${time.map(pad).join('')}.zip`
}

/** The real place of a path whose last folders may not exist yet. */
function realPath(path) {
  return existsSync(path)
    ? realpathSync(path)
    : join(realPath(dirname(path)), path.slice(dirname(path).length))
}

/** Whether `folder` is in a git repo: a backup must never be committed. */
export function isInRepo(folder) {
  let at = realPath(resolve(folder))
  for (;;) {
    if (existsSync(join(at, '.git'))) return true
    if (dirname(at) === at) return false
    at = dirname(at)
  }
}

export function backupFolder(argument, env) {
  const folder =
    argument || env.BACKUP_DIR || join(homedir(), 'onova-backups', 'klientite')
  return isAbsolute(folder) ? folder : resolve(folder)
}

/**
 * Gives a file that is no good backup a name that says so, and returns it:
 * `klientite-2026-12-28-1405-FAILED.zip`. Nothing is deleted or replaced.
 */
export function setAside(path) {
  const base = path.replace(/\.zip$/, '-FAILED')
  let aside = `${base}.zip`
  for (let n = 2; existsSync(aside); n++) aside = `${base}-${n}.zip`
  renameSync(path, aside)
  return aside
}

async function main() {
  const folder = backupFolder(process.argv[2], process.env)
  if (isInRepo(folder)) {
    console.error(
      `${folder} is inside a git repo. A backup holds clients' data: choose a folder outside.`,
    )
    return false
  }
  // Only this user reads it: names, phones and photos of real people.
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, backupName(new Date()))
  if (existsSync(path)) {
    console.error(`${relative(process.cwd(), path)} is already there.`)
    return false
  }
  const { status } = spawnSync(
    'npx',
    ['convex', 'export', '--prod', '--include-file-storage', '--path', path],
    { stdio: 'inherit' },
  )
  const written = existsSync(path)
  if (written) chmodSync(path, 0o600)
  if (status !== 0 || !written) {
    console.error('The export failed: there is no new backup.')
  } else if (await report(path)) return true
  if (written) {
    console.error(
      `Don't restore from it. It is kept, renamed to:\n${setAside(path)}`,
    )
  }
  return false
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (!(await main())) process.exitCode = 1
}
