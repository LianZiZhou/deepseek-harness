/**
 * Text of the summarization directive that ends every model-backed summary request.
 *
 * The directive has two parts: guidance on what a summary should keep, which a user can replace,
 * and fixed rules that the checkpoint format depends on.
 *
 * This module has no Cordis dependency, so settings pages can show both parts.
 * @module @deepseek-ai/dsh-compaction/instruction
 */

/** Tag that opens the summary inside a checkpoint message. */
export const SUMMARY_OPEN_TAG = '<compacted-summary>'

/** Tag that closes the summary inside a checkpoint message. */
export const SUMMARY_CLOSE_TAG = '</compacted-summary>'

/** What a summary keeps, when the user wrote no guidance. */
export const DEFAULT_COMPACTION_GUIDANCE = [
  'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.',
  '',
  'Include:',
  '- Current progress and key decisions made',
  '- Important context, constraints, or user preferences',
  '- What remains to be done (clear next steps)',
  '- Any critical data, examples, or references needed to continue',
  '',
  'Be concise, structured, and focused on helping the next LLM seamlessly continue the work.',
].join('\n')

/** Rules appended after the guidance of every directive; a user cannot replace them. */
export const COMPACTION_RULES = [
  '- Output only the checkpoint text: do not call any tool.',
  `- If the conversation contains an earlier ${SUMMARY_OPEN_TAG} block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.`,
].join('\n')

/** Choices that change the directive of one summary request. */
export interface CompactionInstructionOptions {
  /** Replaces {@link DEFAULT_COMPACTION_GUIDANCE}; blank text keeps the default. */
  readonly guidance?: string | undefined
  /** Request for this compaction only, placed between the guidance and the rules; blank text adds nothing. */
  readonly request?: string | undefined
}

/**
 * Compose the complete directive.
 * @param options - user guidance and the request for this compaction, when present.
 * @returns the text of the final user message in the summary request.
 */
export function compactionInstruction(options: CompactionInstructionOptions = {}): string {
  const guidance = options.guidance?.trim() ?? ''
  const request = options.request?.trim() ?? ''
  return [
    guidance.length === 0 ? DEFAULT_COMPACTION_GUIDANCE : guidance,
    ...request.length === 0 ? [] : [`The user asked for this in the current compaction:\n${request}`],
    `${COMPACTION_RULES}\n`,
  ].join('\n\n')
}
