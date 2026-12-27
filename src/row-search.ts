import type { ContentRow } from './inspector-types.ts'
import { contextKernel } from './working-set.ts'

// Only searchable labels cross the boundary. Keep the same locale folding as
// the UI and index the ordered rows once per immutable view (at most 4 MiB).
const cache = new WeakMap<readonly ContentRow[], Uint16Array | null>()
const limit = 2_097_152
const header = 1025
const label = (row: ContentRow) => (row.title + ' ' + row.source).toLocaleLowerCase()

function compile(rows: readonly ContentRow[]) {
  const fields: string[] = []
  let size = header
  for (const row of rows) {
    const field = label(row)
    size += 1 + field.length
    if (field.length > 65535 || size > limit) return null
    fields.push(field)
  }
  const data = new Uint16Array(size)
  let offset = header
  for (const field of fields) {
    data[offset++] = field.length
    for (let i = 0; i < field.length; i++) data[offset++] = field.charCodeAt(i)
  }
  return data
}

export function matchingLabels(rows: readonly ContentRow[], needle: string): readonly ContentRow[] {
  if (!needle) return rows
  if (rows.length >= 256 && rows.length <= 50000 && needle.length < header) {
    if (!cache.has(rows)) cache.set(rows, compile(rows))
    const data = cache.get(rows)
    if (data) {
      const query = data.subarray(header - needle.length - 1)
      query[0] = needle.length
      for (let i = 0; i < needle.length; i++) query[i+1] = needle.charCodeAt(i)
      const ids = contextKernel(11, query)
      query.fill(0, 0, 1 + needle.length)
      if (ids?.[0] === rows.length && ids.length <= rows.length + 1) {
        const found: ContentRow[] = []
        for (let i = 1; i < ids.length; i++) {
          const id = ids[i]!
          if (!Number.isInteger(id) || !rows[id] || (i > 1 && id <= ids[i-1]!)) break
          found.push(rows[id]!)
        }
        if (found.length === ids.length - 1) return found
      }
    }
  }
  return rows.filter(row => label(row).includes(needle))
}
