/**
 * Validation and application of the browser decisions that answer a held message.
 *
 * @module
 */
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SubagentMessageDecision } from '@deepseek-ai/dsh-subagent'
import z from '@deepseek-ai/schemastery'
import type { SubagentDebuggerDecision } from './types.ts'

/** Browser decision fields, validated because they arrive over the wire. */
const DecisionSchema = z.union([
  z.object({ action: z.const('send').required(), text: z.string() }),
  z.object({ action: z.const('interrupt').required() }),
]).required()

/**
 * Validate a browser decision.
 * @param value - the decision the forwarded waterfall returned.
 * @returns the decision.
 * @throws TypeError when the value is not a decision.
 */
export function parseDecision(value: unknown): SubagentDebuggerDecision {
  try {
    return DecisionSchema(value as never)
  } catch (error: unknown) {
    throw new TypeError('subagent-debugger: the browser returned an invalid decision', { cause: error })
  }
}

/**
 * Apply a browser decision to the held blocks.
 * @param content - the held message blocks.
 * @param decision - the validated browser decision.
 * @returns the delivery decision for `subagent/before-message`.
 */
export function applyDecision(content: readonly ContentBlock[], decision: SubagentDebuggerDecision): SubagentMessageDecision {
  if (decision.action === 'interrupt') return { kind: 'interrupt' }
  if (decision.text === undefined) return { kind: 'send', content }
  return {
    kind: 'send',
    content: [{ type: 'text', text: decision.text }, ...content.filter(block => block.type !== 'text')],
  }
}

/**
 * Join the text blocks of a message for display and editing.
 * @param content - message blocks.
 * @returns text blocks joined by blank lines, and the count of other blocks.
 */
export function textOf(content: readonly ContentBlock[]): { text: string; attachments: number } {
  const texts: string[] = []
  let attachments = 0
  for (const block of content) {
    if (block.type === 'text') texts.push(block.text)
    else attachments++
  }
  return { text: texts.join('\n\n'), attachments }
}
