import type { RequestMessage } from '@deepseek-ai/dsh-llm'
import type { Policy } from './policy.ts'
import { reduceText } from './reducer.ts'

type Limits = Pick<Policy, 'toolResultsMode' | 'toolResultsMaxChars' | 'toolResultsMinSavings'>
const unsafe = /dsh-spill|dsh-context-archive|Read the full result from|output was dropped|truncat(?:ed|ion)|\bstderr\b|\bwarn\b|\btimeout\b|\bexit(?:ed)?\s+(?:with\s+)?[1-9]|截断|已省略|未完成|中断/iu

/**
 * Ephemeral summary input only. A duplicate may refer only to an intact
 * earlier result in this very request. Never look up another span or session.
 */
export function summaryMessages(messages: readonly RequestMessage[], policy: Limits, cachedTokens: number,
  estimate: (message: RequestMessage) => number): readonly RequestMessage[] {
  if (policy.toolResultsMode === 'off') return messages
  const calls = new Map<string, { name: string; args: string }>()
  const originals = new Map<string, Map<string, number>>()
  const bounds = { maxInputChars: policy.toolResultsMaxChars, minSavingsChars: policy.toolResultsMinSavings }
  let prefix = 0, ordinal = 0
  return messages.map((message): RequestMessage => {
    const cached = prefix < cachedTokens
    if (cached) prefix += estimate(message)
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'tool-call' && (block.name === 'bash' || block.name === 'read')) {
          calls.set(block.id, { name: block.name, args: block.arguments })
        }
      }
    }
    if (message.role !== 'tool') return message
    ordinal++
    const call = calls.get(message.toolCallId)
    calls.delete(message.toolCallId)
    if (!call || message.isError !== false || message.content.length !== 1) return message
    const block = message.content[0]
    if (block.type !== 'text' || Object.keys(block).length !== 2) return message
    const text = block.text
    if (text.length < Math.max(400, bounds.minSavingsChars) || text.length > bounds.maxInputChars || unsafe.test(text)) return message
    // Only strip read's line-number decoration for the protection check.
    // The lookup key and retained original always include the exact bytes.
    const checked = call.name === 'read' ? text.replace(/^[ \t]*\d+[ \t]*[│|:]/gmu, '') : text
    const result = reduceText(checked, bounds)
    if (result.reduced === undefined && result.reason !== 'no_collapsible_run' && result.reason !== 'missing_savings') return message
    const key = call.name + '\0' + call.args
    let copies = originals.get(key)
    if (!copies) originals.set(key, copies = new Map())
    const earlier = copies.get(text)
    const replacement = earlier ? '[Same output as tool result #' + earlier + ' in this request.]'
      : call.name === 'bash' ? result.reduced : undefined
    if (!cached && replacement && text.length - replacement.length >= bounds.minSavingsChars) {
      return { ...message, content: [{ type: 'text', text: replacement }] }
    }
    if (!earlier) copies.set(text, ordinal)
    return message
  })
}
