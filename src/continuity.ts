import { contextKernel } from './working-set.ts'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import { readStoredCheckpoint, type CheckpointValue } from './checkpoint.ts'

// Quotes are evidence, never a second instruction channel. Only short standalone
// lines from real, appended user messages qualify. Never extract from a tool,
// attachment, subagent, pasted transcript, or a generated summary on its own.
const change = /纠正|更正|取消|撤销|作废|改成|改为|改用|改回|换成|不再|不要再|之前.{0,16}不算|已完成|\b(?:cancel(?:led|ed)?|revoke|supersede|instead|correction|no longer|change to|completed(?=:))\b/iu
const directive = /必须|不得|禁止|不要|不准|不允许|只能|只允许|只做|先别|务必|保留|决定|确定用|就用|要求|待办|待完成|还要|记得|未经.{0,10}同意|\b(?:must|never|do not|keep|pending|todo|decision|required)\b/iu
const sensitive = /密码|密钥|口令|私钥|令牌|凭证|验证码|password|secret|api[ _-]?key|authorization:|bearer\s|cookie|token\s*[:=]|[\w-]{32,}/iu
const marker = '〔用户原文 #'
const limit = 8
type Fact = { seq: number; line: string; key: string; priority: number; task?: string; closed?: string }

// Preserve raw spans and source boundaries. A code block may span several
// text parts. Never promote a line extracted from a quoted transcript.
function sentences(row: string) {
  const positions = row.length >= 256 ? contextKernel(4, row) : undefined
  if (!positions) return row.split(/[。！？；;]/u)
  const lines: string[] = []
  let start = 0
  for (const end of positions) {
    lines.push(row.slice(start,end-1))
    start = end
  }
  return lines
}

function userLines(session: Session, seq: SessionSeq) {
  const e = session.eventAt(seq)
  if (e?.type !== 'user/message' || e.surfaceOp !== 'append' || e.data.source.kind !== 'user') return []
  const lines: string[] = []
  let fence = ''
  const roles: string[] = []
  const mixed = e.data.content.some(b=>b.type==='text' && /\x60{3}|~~~|<\/?(?:system|assistant|tool|compacted-summary)\b/iu.test(b.text))
  for (const b of e.data.content) {
    if (b.type !== 'text') continue
    for (const raw of b.text.split(/\r\n?|\n/u)) {
      const line = raw.trim()
      if (!line) continue
      if (fence) {
        if (line.startsWith(fence) && [...line].every(c=>c===fence[0])) fence = ''
        continue
      }
      const open = /^(\x60{3,}|~{3,})/u.exec(line)
      if (open) { fence = open[1]!; continue }
      if (/<\/?(?:system|assistant|tool|compacted-summary)\b/iu.test(line)) {
        for (const tag of line.matchAll(/<(\/?)(system|assistant|tool|compacted-summary)\b[^>]*>/giu)) {
          const role = tag[2]!.toLowerCase()
          if (!tag[1]) roles.push(role)
          else if (roles.at(-1) === role) roles.pop()
        }
        continue
      }
      if (roles.length || /^(?: {4}|\t)/u.test(raw) || /^[>{|#“"‘「『]/u.test(line)
        || /\x60|~~~|^\s*(?:assistant|tool|system|user)\s*[:：]/iu.test(line)
        || line.includes(marker) || sensitive.test(line)) continue
      // Preserve the previous strict rule for arbitrary directives in pasted
      // material. Only standalone explicit changes can escape mixed content.
      const parts = change.test(line) ? sentences(line) : [line]
      for (let chunk of parts) {
        chunk = chunk.trim()
        if (!chunk || /^[>{|#“"‘「『]/u.test(chunk)) continue
        const explicit = /^(?:纠正|更正|取消待办|撤销|已完成|correction|cancel(?:led|ed)?|completed)\s*[:：]/iu.test(chunk)
        if (mixed && !explicit) continue
        if (chunk.length > 180 && explicit) {
          // A short numeric assignment followed by explanatory prose is
          // unambiguous. Never truncate a path or an arbitrary sentence.
          const numeric = /^(.{1,50}?(?:改为|改成|设为|=)\s*[-+]?\d+(?:\.\d+)?%?)[，,]/u.exec(chunk)
          if (numeric) chunk = numeric[1]!
        }
        if (chunk.length > 180) {
          if (change.test(chunk)) throw new Error('更正内容无法安全摘录，原文保留')
          continue
        }
        if (change.test(chunk) || directive.test(chunk)) lines.push(chunk)
      }
    }
  }
  return lines
}
export function hasUserCorrection(session: Session, seqs: readonly SessionSeq[]) {
  return seqs.some(seq => userLines(session, seq).some(line => change.test(line)))
}

// Only retire a prior literal for an explicit same-key assignment or a named
// task. Do not guess that similar words, paraphrases or two paths mean the same.
function fact(seq: number, line: string): Fact {
  const payload = line.replace(/^(?:纠正|更正|决定|要求|decision|correction)\s*[:：]\s*/iu, '')
  const task = /^(?:待办|待完成|取消待办|取消|撤销|已完成|pending|todo|cancel(?:led|ed)?|completed)\s*[:：]\s*(.+)$/iu.exec(payload)
  const assignment = /^([\p{L}\p{N}_. -]{1,32}?)\s*(?:改为|改成|改用|改回|换成|设为|=|\s+is now\s+)\s*[^=]/iu.exec(payload)
  const key = task ? 'task:' + task[1] : assignment ? 'set:' + assignment[1]!.trim() : 'line:' + line
  const openTask = task && /^(?:待办|待完成|pending|todo)/iu.test(payload)
  return { seq, line, key, priority: change.test(line) ? 3 : openTask ? 1 : 2,
    ...(task ? openTask ? { task: task[1] } : { closed: task[1] } : {}) }
}

// Carry the intersection along each path. A numbered quote may be rendered
// literally in the next checkpoint, but its original sequence must still match.
function visibleRows(value: CheckpointValue, parent?: ReadonlySet<string>) {
  const rows = new Set([value.goal, ...value.constraints, ...value.pending, ...value.evidence, value.next])
  const literal = (row: string) => row.replace(/^〔用户原文 #\d+，后续更正优先〕/u, '')
  // A labelled user closure may be stored only in completed. Don't turn
  // ordinary completed work back into active instructions or pending tasks.
  for (const row of value.completed) if (row.length <= 230 && fact(0, literal(row)).closed) rows.add(row)
  if (!parent) return rows
  const common = new Set<string>()
  for (const row of rows) if (parent.has(row) || parent.has(literal(row))) common.add(row)
  for (const row of parent) if (row.startsWith(marker) && rows.has(literal(row))) common.add(row)
  return common
}

/**
 * Follow only this transaction's checkpoint ancestry. Require an exact match
 * in the visible checkpoint as well as the original event. A quote dropped by
 * an earlier merge must never be resurrected from archived history.
 */
export function continuityFacts(session: Session, seqs: readonly SessionSeq[]) {
  const facts: Fact[] = []
  let remaining = 50000
  for (const seq of seqs) {
    const node = session.eventAt(seq)
    if (node?.type !== 'user/message') continue
    if (node.data.source.kind === 'user') {
      for (const line of userLines(session, seq)) facts.push(fact(seq, line))
      continue
    }
    if (node.data.source.kind !== 'compact-checkpoint') continue
    const queue: { seq: SessionSeq; parent?: ReadonlySet<string> }[] = [{ seq }]
    const seen = new Map<number, Set<string>>()
    while (queue.length) {
      if (remaining-- <= 0) throw new Error('无法完整核对摘要来源，原文保留')
      const {seq: item, parent} = queue.pop()!
      const event = session.eventAt(item)
      if (event?.type !== 'user/message') continue
      if (event.data.source.kind === 'compact-checkpoint') {
        const visible = readStoredCheckpoint(event.data.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n'))
        if (!visible) continue
        const recorded = visibleRows(visible, parent)
        const visited = seen.get(item)
        if (visited) for (const row of recorded) {
          if (visited.has(row)) recorded.delete(row)
          else visited.add(row)
        }
        if (!recorded.size) continue
        if (!visited) seen.set(item, new Set(recorded))
        for (const source of event.sourceEventSeqs ?? []) {
          if (source >= item) continue
          if (queue.length >= remaining) throw new Error('无法完整核对摘要来源，原文保留')
          queue.push({seq: source, parent: recorded})
        }
      } else if (parent && event.data.source.kind === 'user') {
        for (const line of userLines(session, item)) {
          if (parent.has(line) || parent.has(quote(item, line))) facts.push(fact(item, line))
        }
      }
    }
  }
  const active = new Map<string, Fact>(), retired = new Map<string, string>(), reopened = new Set<string>()
  facts.sort((a,b) => a.seq - b.seq)
  const keys = new Map<string,number>()
  const encoded = new Float64Array(facts.length * 2)
  for(const [i,item] of facts.entries()) {
    if(!keys.has(item.key)) keys.set(item.key,keys.size)
    encoded[2*i] = keys.get(item.key)!
    encoded[2*i+1] = item.closed ? 2 : item.task ? 1 : 0
  }
  const current = contextKernel(2,encoded)
  if(current) {
    for(let i=0;i<current.length;i+=2){
      const item = facts[current[i]!]!
      active.set(item.key,item)
      if(current[i+1] && item.task) reopened.add(item.task)
    }
  } else for (const item of facts) {
    const older = active.get(item.key)
    if (older?.closed && item.task) reopened.add(item.task)
    if (item.closed) reopened.delete(item.closed)
    active.set(item.key, item)
  }
  // A model may copy the entire numbered quote into goal or next.
  // Match the verified sequence as well as the text, including repeats.
  for (const item of facts) {
    const latest = active.get(item.key)!.line
    if (item.line === latest) continue
    retired.set(item.line, latest)
    retired.set(quote(item.seq, item.line), latest)
  }
  const closed = new Set([...active.values()].flatMap(item => item.closed ? [item.closed] : []))
  return { active: [...active.values()].sort((a,b) => b.priority - a.priority || b.seq - a.seq), retired, closed, reopened }
}

function quote(seq: number, line: string) {
  return `${marker}${seq}，后续更正优先〕${line}`
}

/** Add only missing, source-verifiable quotes. Each accepted addition must fit
 * the fully rendered checkpoint, including its wrapper and every older span. */
export function retainEvidence(value: CheckpointValue, facts: ReturnType<typeof continuityFacts>,
  fits: (candidate: CheckpointValue) => boolean): CheckpointValue {
  const keep = (row: string) => !row.startsWith(marker) && !facts.retired.has(row)
  const pending = value.pending.filter(row => keep(row) && !facts.closed.has(row.replace(/^(?:待办|待完成|pending|todo)\s*[:：]\s*/iu, '')))
  const completed = value.completed.filter(row => keep(row) && !facts.reopened.has(row.replace(/^(?:已完成|completed)\s*[:：]\s*/iu, '')))
  const goal = facts.retired.get(value.goal) ?? value.goal
  const next = facts.retired.get(value.next) ?? value.next
  let result = { ...value, goal, next, completed, constraints: value.constraints.filter(keep), pending,
    evidence: value.evidence.filter(keep) }
  const recorded = new Set([result.goal, ...result.constraints, ...result.pending, ...result.evidence, ...result.completed, result.next])
  // Bound costly full-message measurements separately from accepted quotes.
  const ceiling = Math.min(100, result.evidence.length + limit)
  let attempts = limit * 2
  for (const item of facts.active) {
    if (result.evidence.length >= ceiling || attempts === 0) break
    if (recorded.has(item.line) || (item.task && result.completed.includes(item.task))) continue
    attempts--
    const next = { ...result, evidence: [...result.evidence, quote(item.seq, item.line)] }
    if (fits(next)) result = next
  }
  const present = new Set([result.goal, result.next, ...result.constraints, ...result.evidence, ...result.pending, ...result.completed])
  for (const item of facts.active) {
    if (item.priority === 3 && !item.closed && !present.has(item.line) && !present.has(quote(item.seq,item.line))) {
      throw new Error('更正内容超出安全摘要预算，原文保留')
    }
  }
  return result
}
