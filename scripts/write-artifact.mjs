import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'

// The startup guard checks ctime. Rebuilding unchanged bytes must not make a
// running process look as though a new plugin was installed after it started.
export async function writeArtifact(file, bytes) {
  const content = Buffer.from(bytes)
  try {
    if ((await readFile(file)).equals(content)) return
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, content, { flag: 'wx' })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}
