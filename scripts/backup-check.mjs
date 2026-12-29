// Reads a Convex export from end to end and says whether it could be restored:
// the zip is whole, every table of the schema is in it, every line is a
// document, and every stored file has the size and checksum Convex gave it.
//
//   pnpm backup:check <file.zip>
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readZip } from './read-zip.mjs'

/** The tables convex/schema.ts declares. */
export function schemaTables() {
  const schema = readFileSync(
    new URL('../convex/schema.ts', import.meta.url),
    'utf8',
  )
  return [...schema.matchAll(/^ {2}(\w+): defineTable\(/gm)].map(
    ([, name]) => name,
  )
}

async function* linesOf(content) {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of content) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = lines.pop()
    yield* lines
  }
  yield rest + decoder.decode()
}

/** A line as a document, or null. */
function parseDocument(line) {
  try {
    const document = JSON.parse(line)
    return typeof document._id === 'string' ? document : null
  } catch {
    return null
  }
}

/**
 * Returns how many documents each table holds and how many files there are.
 * Throws with everything that is wrong.
 */
export async function checkBackup(path, tables = schemaTables()) {
  const documents = {}
  const problems = []
  /** What `_storage/documents.jsonl` says of each file, by its id. */
  const listed = new Map()
  const stored = new Map()

  await readZip(path, async (name, content) => {
    // `_tables` lists the tables: no documents of its own.
    const table = /^(_storage|[^/_][^/]*)\/documents\.jsonl$/.exec(name)?.[1]
    const fileId = /^_storage\/([^/.]+)(?:\.[^/]*)?$/.exec(name)?.[1]
    if (table) {
      documents[table] = 0
      for await (const line of linesOf(content)) {
        if (line.trim() === '') continue
        const document = parseDocument(line)
        if (!document) problems.push(`${table}: a line that is not a document`)
        else {
          documents[table] += 1
          if (table === '_storage') listed.set(document._id, document)
        }
      }
    } else if (fileId) {
      const hash = createHash('sha256')
      let size = 0
      for await (const chunk of content) {
        hash.update(chunk)
        size += chunk.length
      }
      stored.set(fileId, { size, sha256: hash.digest('base64') })
    } else {
      // Read to its end all the same: that is what checks it.
      for await (const _ of content);
    }
  })

  for (const table of [...tables, '_storage']) {
    if (!(table in documents)) problems.push(`${table}: missing`)
  }
  for (const [id, { size, sha256 }] of listed) {
    const file = stored.get(id)
    if (!file) problems.push(`file ${id}: missing`)
    else if (file.size !== size || file.sha256 !== sha256) {
      problems.push(`file ${id}: damaged`)
    }
  }
  if (problems.length > 0) {
    throw new Error([...new Set(problems)].join('\n'))
  }
  const { _storage: files = 0, ...rest } = documents
  return { documents: rest, files }
}

export async function report(path) {
  try {
    const { documents, files } = await checkBackup(path)
    const total = Object.values(documents).reduce((a, b) => a + b, 0)
    for (const [table, count] of Object.entries(documents).sort()) {
      if (count > 0) console.log(`  ${table}: ${count}`)
    }
    if (total === 0) throw new Error('it holds no documents at all')
    console.log(`Readable: ${total} documents and ${files} files.\n${path}`)
    return true
  } catch (error) {
    console.error(`This backup can't be used:\n${error.message}\n${path}`)
    return false
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const path = process.argv[2]
  if (!path) {
    console.error('Usage: pnpm backup:check <file.zip>')
    process.exitCode = 1
  } else if (!(await report(resolve(path)))) process.exitCode = 1
}
