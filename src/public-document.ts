const MAX_BYTES = 512 * 1024
const invalid = (): never => { throw new Error('Invalid public document') }

/** Bounded anonymous GET. Callers supply a fixed or strictly allowlisted official URL. */
export async function publicDocument(url: string, type: 'text/html' | 'application/json', signal: AbortSignal, request: typeof fetch) {
  const response = await request(url, { signal, credentials: 'omit', redirect: 'error', cache: 'no-store' })
  if (response.status !== 200 || !response.body || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== type
    || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel()
    return invalid()
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0, html = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > MAX_BYTES) return invalid()
      html += decoder.decode(chunk.value, { stream: true })
    }
    return html + decoder.decode()
  } finally { await reader.cancel() }
}
