import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterAll, describe, expect, it } from 'vitest'
import { backupFolder, backupName, isInRepo } from './backup.mjs'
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
