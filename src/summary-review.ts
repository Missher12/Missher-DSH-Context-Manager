import type { CheckpointValue } from './checkpoint.ts'

export type CheckpointField = keyof CheckpointValue
const FIELDS = ['goal', 'constraints', 'completed', 'pending', 'evidence', 'next', 'uncertainties'] as const satisfies readonly CheckpointField[]
const MAX_ANCHORS = 40
const quotedPath = /(?<quote>["'`])(?<quotedPath>\/[^"'\r\n`<>]{1,240})\k<quote>/gu
const clauseWhitespace = new RegExp([quotedPath.source, /\s+/.source].join('|'), 'gu')
const normalize = (value: string) => value.trim().replace(clauseWhitespace, part => /^\s/u.test(part) ? ' ' : part)
const values = (checkpoint: CheckpointValue, field: CheckpointField): string[] => {
  const value = checkpoint[field]
  return typeof value === 'string' ? [value] : value
}

export interface CheckpointChange { text: string; field: CheckpointField }
export interface CheckpointMove { text: string; from: CheckpointField; to: CheckpointField }

/** Exact-text comparison only; a changed sentence is never called a semantic loss. */
export function compareCheckpointValues(previous: CheckpointValue, current: CheckpointValue) {
  const oldRows = FIELDS.flatMap(field => values(previous, field).map(text => ({ text, field, key: normalize(text) })))
  const newRows = FIELDS.flatMap(field => values(current, field).map(text => ({ text, field, key: normalize(text) })))
  const oldLeft = new Set(oldRows.map((_, index) => index))
  const newLeft = new Set(newRows.map((_, index) => index))
  const retained: CheckpointChange[] = []
  const moved: CheckpointMove[] = []
  for (let oldIndex = 0; oldIndex < oldRows.length; oldIndex++) {
    const old = oldRows[oldIndex]!
    const newIndex = newRows.findIndex((row, index) => newLeft.has(index) && row.field === old.field && row.key === old.key)
    if (newIndex < 0) continue
    oldLeft.delete(oldIndex); newLeft.delete(newIndex)
    retained.push({ text: newRows[newIndex]!.text, field: old.field })
  }
  for (const oldIndex of [...oldLeft]) {
    const old = oldRows[oldIndex]!
    const newIndex = newRows.findIndex((row, index) => newLeft.has(index) && row.field !== old.field && row.key === old.key)
    if (newIndex < 0) continue
    const next = newRows[newIndex]!
    oldLeft.delete(oldIndex); newLeft.delete(newIndex)
    moved.push({ text: next.text, from: old.field, to: next.field })
  }
  return {
    retained,
    moved,
    added: [...newLeft].map(index => ({ text: newRows[index]!.text, field: newRows[index]!.field })),
    missing: [...oldLeft].map(index => ({ text: oldRows[index]!.text, field: oldRows[index]!.field })),
  }
}

/** Choose only the nearest earlier applied compression, ordered by immutable checkpoint seq. */
export function previousAppliedCheckpoint<T extends { id: string; kind: string; applied: boolean; checkpointSeq?: number }>(entries: readonly T[], currentSeq: number): T | null {
  return [...entries].filter(entry => entry.kind === 'compact' && entry.applied
    && typeof entry.checkpointSeq === 'number' && entry.checkpointSeq < currentSeq)
    .sort((a, b) => a.checkpointSeq! - b.checkpointSeq!).at(-1) ?? null
}

export interface RetentionSource { id: string; text: string; complete?: boolean }
export interface RetentionEvidenceItem { text: string; sourceIds: string[]; status: 'found' | 'review' }

type Anchor = { text: string; kind: 'path' | 'version' | 'date' | 'percent' | 'clause' }
const constraint = /(?:必须|不得|不允许|不能|不要|保留|仅限|只能|待完成|未完成|待办|TODO|MUST(?: NOT)?|DO NOT|KEEP|PENDING|已完成|已验证|已验收|结论|结果为)/iu
// Consume whole literals before recognizing sentence punctuation. A quoted path can contain spaces.
const tokens = new RegExp([
  quotedPath.source,
  /(?<path>(?<![\p{L}\p{N}._~%:@+\/-])(?:[A-Za-z]:)?\/(?:[\p{L}\p{N}._~%:@+!-]+\/)+[\p{L}\p{N}._~%:@+!-]*[\p{L}\p{N}_~%:@+-])/u.source,
  /(?<version>(?<![A-Za-z0-9_.])v\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?![A-Za-z0-9_]|\.[A-Za-z0-9]))/.source,
  /(?<date>\b\d{4}-\d{2}-\d{2}(?![A-Za-z0-9]))/.source,
  /(?<percent>(?<![A-Za-z0-9.+−-])[+−-]?\d+(?:\.\d+)?%(?![A-Za-z0-9]))/.source,
  /(?<end>[。！？；;\n]+|[.!?]+(?=\s|$))/.source,
].join('|'), 'gu')

function literalEvidence(text: string, complete = true) {
  const atoms: Anchor[] = []
  let sentenceAtoms: Anchor[] = []
  let start = 0
  let omitted = false
  function finish(end: number) {
    const clause = normalize(text.slice(start, end))
    atoms.push(...sentenceAtoms)
    sentenceAtoms = []
    if (constraint.test(clause)) {
      // A shortened constraint can contradict its missing suffix. Never mark its prefix as retained.
      if (clause.length <= 240) atoms.push({ text: clause, kind: 'clause' })
      else omitted = true
    }
  }
  for (const match of text.matchAll(tokens)) {
    const group = match.groups!
    if (group.end) {
      if (!complete && match.index + match[0].length === text.length && group.end.endsWith('.')) break
      finish(match.index)
      start = match.index + match[0].length
    } else {
      const kind = group.quotedPath || group.path ? 'path' : group.version ? 'version' : group.date ? 'date' : 'percent'
      sentenceAtoms.push({ text: group.quotedPath ?? match[0], kind })
    }
  }
  if (complete) finish(text.length)
  return { atoms, omitted }
}

/** Compare whole normalized literals within individual fields; a miss only requests review. */
export function reviewRetentionEvidence(summary: CheckpointValue, sources: readonly RetentionSource[], sourcesComplete = true) {
  const key = (anchor: Anchor) => `${anchor.kind}:${anchor.text}`
  const fields = FIELDS.flatMap(field => values(summary, field))
  const retained = new Set(fields.flatMap(text => literalEvidence(text).atoms.map(key)))
  // A source can quote a path containing spaces while the summary repeats it unquoted.
  function pathInField(path: string) {
    const continuation = /[\p{L}\p{N}._~%:@+\/-]/u
    return fields.some(field => {
      const text = field.replace(quotedPath, '\n')
      for (let i = text.indexOf(path); i >= 0; i = text.indexOf(path, i + 1)) {
        const end = i + path.length
        if (!continuation.test(text[i - 1] ?? '') && /^(?:$|[，。！？；,;!?]|\.(?:\s|$))/u.test(text.slice(end))) return true
      }
      return false
    })
  }
  const evidence = new Map<string, { anchor: Anchor; ids: Set<string> }>()
  let scanComplete = sources.length > 0 && sourcesComplete
  for (const source of sources) {
    const { atoms, omitted } = literalEvidence(source.text, source.complete)
    if (omitted || source.complete === false) scanComplete = false
    for (const anchor of atoms) {
      const id = key(anchor)
      const held = evidence.get(id)
      if (held) held.ids.add(source.id)
      else if (evidence.size < MAX_ANCHORS) evidence.set(id, { anchor, ids: new Set([source.id]) })
      else scanComplete = false
    }
  }
  const items: RetentionEvidenceItem[] = [...evidence].map(([id, { anchor, ids }]) => ({
    text: anchor.text, sourceIds: [...ids], status: retained.has(id) || (anchor.kind === 'path' && anchor.text.includes(' ') && pathInField(anchor.text)) ? 'found' : 'review',
  }))
  return { scanComplete, scope: 'recognized-literal-anchors-only' as const, items }
}
