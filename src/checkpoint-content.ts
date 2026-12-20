import type { ContentBlock } from '@deepseek-ai/dsh-llm'

const PREAMBLE = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.'

export function checkpointContent(summary: readonly ContentBlock[]): ContentBlock[] {
  return [{ type: 'text', text: `${PREAMBLE}\n\n<compacted-summary>` }, ...summary, { type: 'text', text: '</compacted-summary>' }]
}
