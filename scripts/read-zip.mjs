// Reads a zip from its own list of files, one file at a time, so it needs no
// memory for the whole and notices anything cut, missing or damaged.
import { open } from 'node:fs/promises'
import { crc32, createInflateRaw } from 'node:zlib'

const END = 0x06054b50
const END_64 = 0x06064b50
const END_64_LOCATOR = 0x07064b50
const ENTRY = 0x02014b50
const LOCAL = 0x04034b50
/** The end record, and the longest comment that may follow it. */
const END_SIZE = 22
const MAX_COMMENT = 0xffff

const damaged = (why) => new Error(`not a whole zip (${why})`)

/** Where the list of files is, from the record a whole zip ends with. */
async function findList(read, size) {
  const from = Math.max(0, size - END_SIZE - MAX_COMMENT)
  const tail = await read(from, size - from)
  let at = tail.length - END_SIZE
  while (
    at >= 0 &&
    !(
      tail.readUInt32LE(at) === END &&
      at + END_SIZE + tail.readUInt16LE(at + 20) === tail.length
    )
  ) {
    at -= 1
  }
  if (at < 0) throw damaged('its end is missing')
  // A large zip keeps the real numbers in a second record, just before.
  if (at >= 20 && tail.readUInt32LE(at - 20) === END_64_LOCATOR) {
    const end = await read(Number(tail.readBigUInt64LE(at - 12)), 56)
    if (end.readUInt32LE(0) !== END_64) throw damaged('its list is missing')
    return {
      count: Number(end.readBigUInt64LE(32)),
      size: Number(end.readBigUInt64LE(40)),
      offset: Number(end.readBigUInt64LE(48)),
    }
  }
  return {
    count: tail.readUInt16LE(at + 10),
    size: tail.readUInt32LE(at + 12),
    offset: tail.readUInt32LE(at + 16),
  }
}

/** One line of the list, with the large numbers from its zip64 field. */
function readEntry(list, at) {
  if (list.length < at + 46 || list.readUInt32LE(at) !== ENTRY) {
    throw damaged('its list is damaged')
  }
  const nameEnd = at + 46 + list.readUInt16LE(at + 28)
  const extraEnd = nameEnd + list.readUInt16LE(at + 30)
  const numbers = {
    size: list.readUInt32LE(at + 24),
    packed: list.readUInt32LE(at + 20),
    offset: list.readUInt32LE(at + 42),
  }
  for (let extra = nameEnd; extra + 4 <= extraEnd;) {
    const length = list.readUInt16LE(extra + 2)
    if (list.readUInt16LE(extra) === 1) {
      let field = extra + 4
      for (const key of ['size', 'packed', 'offset']) {
        if (numbers[key] !== 0xffffffff) continue
        numbers[key] = Number(list.readBigUInt64LE(field))
        field += 8
      }
    }
    extra += 4 + length
  }
  return {
    ...numbers,
    name: list.toString('utf8', at + 46, nameEnd),
    method: list.readUInt16LE(at + 10),
    crc: list.readUInt32LE(at + 16),
    next: extraEnd + list.readUInt16LE(at + 32),
  }
}

/** Gives each file's name and content (an async iterable) to `onFile`, in turn. */
export async function readZip(path, onFile) {
  const file = await open(path)
  try {
    const { size } = await file.stat()
    const read = async (position, length) => {
      if (position < 0 || length < 0 || position + length > size) {
        throw damaged('it is cut short')
      }
      const buffer = Buffer.alloc(length)
      await file.read(buffer, 0, length, position)
      return buffer
    }
    const where = await findList(read, size)
    const list = await read(where.offset, where.size)
    let at = 0
    for (let i = 0; i < where.count; i++) {
      const entry = readEntry(list, at)
      at = entry.next
      const local = await read(entry.offset, 30)
      if (local.readUInt32LE(0) !== LOCAL) throw damaged(entry.name)
      const start =
        entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
      if (start + entry.packed > size) throw damaged(entry.name)
      await onFile(entry.name, content(file, entry, start))
    }
  } finally {
    await file.close()
  }
}

async function* content(file, entry, start) {
  if (entry.method !== 0 && entry.method !== 8) {
    throw damaged(`${entry.name}: packed in an unknown way`)
  }
  const raw = async function* () {
    let position = start
    const end = start + entry.packed
    while (position < end) {
      const chunk = Buffer.alloc(Math.min(1 << 16, end - position))
      const { bytesRead } = await file.read(chunk, 0, chunk.length, position)
      if (bytesRead === 0) throw damaged(entry.name)
      position += bytesRead
      yield chunk.subarray(0, bytesRead)
    }
  }
  let crc = 0
  let size = 0
  try {
    for await (const chunk of entry.method === 8 ? inflate(raw()) : raw()) {
      crc = crc32(chunk, crc)
      size += chunk.length
      yield chunk
    }
  } catch (error) {
    throw damaged(`${entry.name}: ${error.message}`)
  }
  if (size !== entry.size || crc !== entry.crc) throw damaged(entry.name)
}

function inflate(chunks) {
  const unpack = createInflateRaw()
  void (async () => {
    try {
      for await (const chunk of chunks) {
        if (!unpack.write(chunk)) {
          await new Promise((resolve) => unpack.once('drain', resolve))
        }
      }
      unpack.end()
    } catch (error) {
      unpack.destroy(error)
    }
  })()
  return unpack
}
