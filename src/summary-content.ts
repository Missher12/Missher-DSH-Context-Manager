import { useEffect, useState } from 'react'
import { readStoredCheckpoint, type CheckpointValue } from './checkpoint.ts'
import type { ContentPage, ContentQuery, InspectorApi } from './inspector-types.ts'

const MAX_SUMMARY_CHARS = 64_000
const PAGE_CHARS = 16_000
class InvalidContentPage extends Error {}
const readError = (reason: unknown) => reason instanceof Error && !(reason instanceof InvalidContentPage) ? reason : new Error()
export interface StoredContent {
  pages: ContentPage[]
  complete: boolean
  interrupted?: Error
  checkpoint: CheckpointValue | null
}

/** Each page must belong to this exact request and advance by the returned UTF-16 length. */
export async function readPage(api: InspectorApi, query: ContentQuery, signal: AbortSignal, totalChars?: number): Promise<ContentPage> {
  signal.throwIfAborted()
  const page = await api.content(query, signal)
  signal.throwIfAborted()
  const end = query.offset + page.text.length
  if (page.sessionId !== query.sessionId || page.id !== query.id || page.cutSeq !== query.cutSeq || page.offset !== query.offset
    || (totalChars !== undefined && page.totalChars !== totalChars) || !Number.isSafeInteger(page.totalChars) || end > page.totalChars || page.text.length > PAGE_CHARS
    || (end === page.totalChars ? page.nextOffset !== null : page.text.length === 0 || page.nextOffset !== end)
    || (page.sources && page.sources.offset !== (query.sourceOffset ?? 0))) throw new InvalidContentPage('Invalid content page')
  return page
}

export async function readPages(api: InspectorApi, first: ContentPage, signal: AbortSignal, maxChars: number) {
  const pages = [first]
  let page = first
  while (page.nextOffset !== null && page.nextOffset < maxChars) {
    if (pages.length >= Math.ceil(maxChars / (PAGE_CHARS - 1))) throw new InvalidContentPage('Too many continuation pages')
    const { sessionId, cutSeq, id } = first
    page = await readPage(api, { sessionId, cutSeq, id, offset: page.nextOffset }, signal, first.totalChars)
    pages.push(page)
  }
  return pages
}

export async function readStoredContent(api: InspectorApi, query: ContentQuery, signal: AbortSignal, summary: boolean): Promise<StoredContent> {
  const first = await readPage(api, query, signal)
  let pages = [first]
  if (summary && first.offset === 0 && first.nextOffset !== null && first.totalChars <= MAX_SUMMARY_CHARS) {
    try { pages = await readPages(api, first, signal, MAX_SUMMARY_CHARS) }
    catch (reason) {
      signal.throwIfAborted()
      return { pages, complete: false, checkpoint: null, interrupted: readError(reason) }
    }
  }
  const complete = first.offset === 0 && pages.at(-1)!.nextOffset === null
  return { pages, complete, checkpoint: summary && complete ? readStoredCheckpoint(pages.map(page => page.text).join('')) : null }
}

/** The initial read owns only one row in one immutable cut. Reuse it for review and raw navigation. */
export function useStoredContent(api: InspectorApi, target: string, cutSeq: number, id: string | undefined,
  summary: boolean, offset: number, sourceOffset: number, initial?: StoredContent) {
  const [attempt, setAttempt] = useState(0)
  const [initialRead, setInitialRead] = useState<StoredContent>()
  const [additional, setAdditional] = useState<ContentPage>()
  const [baseError, setBaseError] = useState<Error>()
  const [pageError, setPageError] = useState<Error>()
  const matches = (page?: ContentPage) => page && page.id === id && page.cutSeq === cutSeq && page.sessionId === target
  const cached = matches(initial?.pages[0]) && (!initial?.interrupted || attempt === 0) ? initial : undefined
  const stored = cached ?? (matches(initialRead?.pages[0]) ? initialRead : undefined)
  useEffect(() => {
    setInitialRead(undefined); setBaseError(undefined)
    if (!id || cached) return
    const controller = new AbortController()
    void readStoredContent(api, { sessionId: target, cutSeq, id, offset: 0, ...(summary ? { sourceOffset: 0 } : {}) }, controller.signal, summary)
      .then(value => { if (!controller.signal.aborted) setInitialRead(value) })
      .catch(reason => { if (!controller.signal.aborted) setBaseError(readError(reason)) })
    return () => controller.abort()
  }, [api, target, cutSeq, id, summary, cached, attempt])
  const heldPage = stored?.pages.find(page => page.offset === offset && (page.sources?.offset ?? 0) === sourceOffset)
  useEffect(() => {
    setAdditional(undefined); setPageError(undefined)
    if (!id || !stored || heldPage) return
    const controller = new AbortController()
    void readPage(api, { sessionId: target, cutSeq, id, offset, ...(summary ? { sourceOffset } : {}) }, controller.signal, stored.pages[0]!.totalChars)
      .then(page => { if (!controller.signal.aborted) setAdditional(page) })
      .catch(reason => { if (!controller.signal.aborted) setPageError(readError(reason)) })
    return () => controller.abort()
  }, [api, target, cutSeq, id, summary, stored, heldPage, offset, sourceOffset, attempt])
  const page = heldPage ?? (matches(additional) && additional?.offset === offset && (additional.sources?.offset ?? 0) === sourceOffset ? additional : undefined)
  return { stored, page, error: baseError ?? pageError ?? stored?.interrupted, retry: () => setAttempt(value => value + 1) }
}
