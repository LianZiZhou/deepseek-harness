/**
 * Text of the summarization directive that ends every model-backed summary request.
 *
 * The directive is guidance on what a summary should keep. A user can replace it; fixed rules on the
 * output then follow the user's text.
 *
 * This module has no Cordis dependency, so settings pages can show its text.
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

/** Rules appended when the user replaced {@link DEFAULT_COMPACTION_GUIDANCE}; the user cannot change them. */
export const COMPACTION_RULES = [
  '- Output only the checkpoint text: do not call any tool.',
  `- If the conversation contains an earlier ${SUMMARY_OPEN_TAG} block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.`,
].join('\n')

/** Choices that change the directive of one summary request. */
export interface CompactionInstructionOptions {
  /** Replaces {@link DEFAULT_COMPACTION_GUIDANCE}; blank text keeps the default. */
  readonly guidance?: string | undefined
  /** Request for this compaction only, placed after the guidance and before any rules; blank text adds nothing. */
  readonly request?: string | undefined
}

/**
 * Whether guidance leaves the default in effect, so that no {@link COMPACTION_RULES} follow it.
 * @param guidance - the user's text.
 * @returns true for blank text and for the default itself.
 */
export function isDefaultGuidance(guidance: string): boolean {
  const text = guidance.trim()
  return text.length === 0 || text === DEFAULT_COMPACTION_GUIDANCE
}

/**
 * Compose the complete directive.
 * @param options - user guidance and the request for this compaction, when present.
 * @returns the text of the final user message in the summary request.
 */
export function compactionInstruction(options: CompactionInstructionOptions = {}): string {
  const guidance = options.guidance?.trim() ?? ''
  const request = options.request?.trim() ?? ''
  const parts = [
    guidance.length === 0 ? DEFAULT_COMPACTION_GUIDANCE : guidance,
    ...request.length === 0 ? [] : [`The user asked for this in the current compaction:\n${request}`],
    ...isDefaultGuidance(guidance) ? [] : [COMPACTION_RULES],
  ]
  return `${parts.join('\n\n')}\n`
}
