import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import { readStoredCheckpoint, type CheckpointValue } from './checkpoint.ts'

// Quotes are evidence, never a second instruction channel. Only short standalone
// lines from real, appended user messages qualify. Never extract from a tool,
// attachment, subagent, pasted transcript, or a generated summary on its own.
const change = /纠正|更正|取消|撤销|作废|改成|改为|改用|换成|不再|不要再|之前.{0,16}不算|已完成|\b(?:cancel(?:led|ed)?|revoke|supersede|instead|correction|no longer|change to|completed(?=:))\b/iu
const directive = /必须|不得|禁止|不要|不准|不允许|只能|只允许|只做|先别|务必|保留|决定|确定用|就用|要求|待办|待完成|还要|记得|未经.{0,10}同意|\b(?:must|never|do not|keep|pending|todo|decision|required)\b/iu
const sensitive = /密码|密钥|口令|私钥|令牌|凭证|验证码|password|secret|api[ _-]?key|authorization:|bearer\s|cookie|token\s*[:=]|[\w-]{32,}/iu
const marker = '〔用户原文 #'
const limit = 8
type Fact = { seq: number; line: string; key: string; priority: number; task?: string; closed?: string }

function userLines(session: Session, seq: SessionSeq) {
  const e = session.eventAt(seq)
  if (e?.type !== 'user/message' || e.surfaceOp !== 'append' || e.data.source.kind !== 'user') return []
  const lines: string[] = []
  for (const b of e.data.content) {
    if (b.type !== 'text') continue
    const head = b.text.slice(0, 4096)
    if (/```|~~~|<\/?(?:system|assistant|tool|compacted-summary)\b/iu.test(head)) continue
    const rows = head.split(/\r?\n/u)
    if (head.length < b.text.length) rows.pop() // never carry a partial sentence
    for (const raw of rows) {
      const line = raw.trim()
      if (!line || line.length > 180 || /^[>{|#]/u.test(line) || line.includes(marker) || sensitive.test(line)) continue
      if (change.test(line) || directive.test(line)) lines.push(line)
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
  const assignment = /^([\p{L}\p{N}_. -]{1,32}?)\s*(?:改为|改成|换成|设为|=|\s+is now\s+)\s*[^=]/iu.exec(payload)
  const key = task ? 'task:' + task[1] : assignment ? 'set:' + assignment[1]!.trim() : 'line:' + line
  const openTask = task && /^(?:待办|待完成|pending|todo)/iu.test(payload)
  return { seq, line, key, priority: change.test(line) ? 3 : openTask ? 1 : 2,
    ...(task ? openTask ? { task: task[1] } : { closed: task[1] } : {}) }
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
    const visible = readStoredCheckpoint(node.data.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n'))
    if (!visible) continue
    const recorded = new Set([visible.goal, ...visible.constraints, ...visible.pending, ...visible.evidence, visible.next])
    const queue = [seq], seen = new Set<number>()
    while (queue.length && remaining-- > 0) {
      const item = queue.pop()!
      if (seen.has(item)) continue
      seen.add(item)
      const event = session.eventAt(item)
      if (event?.type !== 'user/message') continue
      if (event.data.source.kind === 'compact-checkpoint') {
        for (const source of event.sourceEventSeqs ?? []) {
          if (source < item && queue.length < remaining) queue.push(source)
        }
      } else {
        for (const line of userLines(session, item)) {
          if (recorded.has(line) || recorded.has(quote(item, line))) facts.push(fact(item, line))
        }
      }
    }
  }
  const active = new Map<string, Fact>(), retired = new Set<string>()
  for (const item of facts.sort((a,b) => a.seq - b.seq)) {
    const older = active.get(item.key)
    if (older && older.line !== item.line) retired.add(older.line)
    active.set(item.key, item)
    retired.delete(item.line)
  }
  const closed = new Set([...active.values()].flatMap(item => item.closed ? [item.closed] : []))
  return { active: [...active.values()].sort((a,b) => b.priority - a.priority || b.seq - a.seq), retired, closed }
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
  let result = { ...value, constraints: value.constraints.filter(keep), pending,
    evidence: value.evidence.filter(keep) }
  const recorded = new Set([result.goal, ...result.constraints, ...result.pending, ...result.evidence, ...result.completed, result.next])
  for (const item of facts.active.slice(0, limit)) {
    if (result.evidence.length >= 100) break
    if (recorded.has(item.line) || (item.task && result.completed.includes(item.task))) continue
    const next = { ...result, evidence: [...result.evidence, quote(item.seq, item.line)] }
    if (fits(next)) result = next
  }
  return result
}
