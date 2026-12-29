import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterAll, describe, expect, it } from 'vitest'
import { backupFolder, backupName, isInRepo, setAside } from './backup.mjs'
import { checkBackup, schemaTables } from './backup-check.mjs'

const folder = mkdtempSync(join(tmpdir(), 'backup-test-'))
afterAll(() => rmSync(folder, { recursive: true }))

// Bytes that don't pack, like a photo's.
const photo = createHash('shake256', { outputLength: 5000 })
  .update('photo')
  .digest()
const lines = (...documents) =>
  strToU8(documents.map((document) => `${JSON.stringify(document)}\n`).join(''))

/** An export as Convex writes it, with some of its entries changed. */
function backup(changes = {}, cut = 0) {
  const entries = {
    'README.md': strToU8('# Export'),
    'clients/documents.jsonl': lines(
      { _id: 'c1', name: 'Мария' },
      { _id: 'c2', name: 'Иван' },
    ),
    'jobs/documents.jsonl': lines(),
    'jobs/generated_schema.jsonl': strToU8('any'),
    '_components/pool/work/documents.jsonl': lines(),
    '_storage/documents.jsonl': lines({
      _id: 'f1',
      size: photo.length,
      sha256: createHash('sha256').update(photo).digest('base64'),
    }),
    '_storage/f1.png': photo,
    ...changes,
  }
  for (const [name, content] of Object.entries(entries)) {
    if (content === null) delete entries[name]
  }
  const path = join(folder, `${crypto.randomUUID()}.zip`)
  const zip = zipSync(entries)
  writeFileSync(path, zip.subarray(0, zip.length - cut))
  return path
}

const check = (path) => checkBackup(path, ['clients', 'jobs'])

describe('checkBackup', () => {
  it('counts what a whole export holds', async () => {
    expect(await check(backup())).toEqual({
      documents: { clients: 2, jobs: 0 },
      files: 1,
    })
  })

  it.each([
    ['a table is missing', { 'jobs/documents.jsonl': null }, /jobs: missing/],
    [
      'a line is not a document',
      { 'clients/documents.jsonl': strToU8('{"_id":"c1"}\n{"_id":') },
      /clients: a line/,
    ],
    ['a file is missing', { '_storage/f1.png': null }, /file f1: missing/],
    [
      'a file is not the one that was stored',
      {
        '_storage/f1.png': photo.map((byte, i) => (i === 40 ? byte ^ 1 : byte)),
      },
      /file f1: damaged/,
    ],
  ])('refuses it when %s', async (_, changes, message) => {
    await expect(check(backup(changes))).rejects.toThrow(message)
  })

  it.each([1, 10, 400, 3000])('refuses one cut %i bytes short', async (cut) => {
    await expect(check(backup({}, cut))).rejects.toThrow(/not a whole zip/)
  })

  it('notices a byte that changed on the disk', async () => {
    const path = backup()
    const zip = readFileSync(path)
    zip[zip.indexOf('_storage/f1.png') + 600] ^= 1
    writeFileSync(path, zip)
    await expect(check(path)).rejects.toThrow(/_storage\/f1.png/)
  })

  it('refuses what is no zip', async () => {
    const path = join(folder, 'page.zip')
    writeFileSync(path, '<html>Sign in</html>')
    await expect(check(path)).rejects.toThrow(/not a whole zip/)
  })

  it('knows the tables of the schema', () => {
    expect(schemaTables()).toEqual(
      expect.arrayContaining(['clients', 'jobs', 'payments', 'files']),
    )
  })
})

describe('where a backup goes', () => {
  it('is named by its date, and names sort by it', () => {
    expect(backupName(new Date(2026, 0, 5, 9, 7))).toBe(
      'klientite-2026-01-05-0907.zip',
    )
  })

  it('takes the folder given, then the env, then one in the home folder', () => {
    expect(backupFolder('/a', { BACKUP_DIR: '/b' })).toBe('/a')
    expect(backupFolder(undefined, { BACKUP_DIR: '/b' })).toBe('/b')
    expect(backupFolder(undefined, {})).toMatch(/onova-backups\/klientite$/)
  })

  it('is never inside a git repo, also when the folder is new', () => {
    const repo = join(folder, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    expect(isInRepo(join(repo, 'backups', 'new'))).toBe(true)
    expect(isInRepo(join(folder, 'elsewhere'))).toBe(false)
    expect(isInRepo(import.meta.dirname)).toBe(true)
  })
})

describe('a backup that failed', () => {
  /** Runs `pnpm backup` with an `npx` of our own: the only one on its PATH. */
  function run(npx) {
    const bin = mkdtempSync(join(folder, 'bin-'))
    const out = mkdtempSync(join(folder, 'out-'))
    writeFileSync(join(bin, 'npx'), `#!/bin/sh\n${npx}\n`, { mode: 0o755 })
    const { status, stderr } = spawnSync(
      process.execPath,
      [resolve(import.meta.dirname, 'backup.mjs'), out],
      { env: { PATH: bin }, encoding: 'utf8' },
    )
    return { status, stderr, names: readdirSync(out) }
  }
  // The export's path is its last argument.
  const write = 'for path; do :; done; printf half > "$path"'

  it.each([
    ['its check', write],
    ['its export, and left a part of it', `${write}; exit 1`],
  ])('%s has a name that says so', (_, npx) => {
    const { status, stderr, names } = run(npx)
    expect(status).toBe(1)
    expect(names).toEqual([
      expect.stringMatching(/^klientite-[\d-]+-FAILED\.zip$/),
    ])
    expect(stderr).toContain(names[0])
  })

  it('leaves nothing when the export wrote nothing', () => {
    expect(run('exit 1')).toMatchObject({ status: 1, names: [] })
  })

  it('takes the place of no other', () => {
    const at = mkdtempSync(join(folder, 'aside-'))
    const path = join(at, 'klientite-2026-01-05-0907.zip')
    const contents = ['first', 'second', 'third']
    const names = contents.map((content) => {
      writeFileSync(path, content)
      return setAside(path)
    })
    expect(existsSync(path)).toBe(false)
    expect(names.map((name) => readFileSync(name, 'utf8'))).toEqual(contents)
  })
})
