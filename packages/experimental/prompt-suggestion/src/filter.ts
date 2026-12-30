/**
 * 12-rule output quality filter for predicted follow-up user prompts (#17).
 *
 * Ensures prompt suggestions stay concise, user-voiced, single-line, and
 * free of assistant chatter, meta-labels, or duplicate prompts.
 *
 * @module @deepseek-ai/dsh-prompt-suggestion/filter
 */

/** Named rejection reason for each of the 12 quality filter rules. */
export type FilterRejectionRule =
  | 'empty'
  | 'meta_dismissal'
  | 'too_long'
  | 'multiline_or_fence'
  | 'assistant_voice'
  | 'meta_commentary'
  | 'directed_question'
  | 'empty_after_strip'
  | 'markdown_structure'
  | 'apology_or_refusal'
  | 'malformed_slash_command'
  | 'duplicate_previous_prompt'

/** Outcome of {@link filterPromptSuggestion}. */
export type FilterResult =
  | { readonly accepted: true; readonly text: string }
  | { readonly accepted: false; readonly rule: FilterRejectionRule }

/** Optional tuning for {@link filterPromptSuggestion}. */
export interface FilterOptions {
  /** Maximum characters permitted. Defaults to `120`. */
  readonly maxChars?: number
  /** Maximum whitespace-separated words permitted. Defaults to `16`. */
  readonly maxWords?: number
  /** Most recent user prompt text to reject exact/case-insensitive duplicates. */
  readonly previousUserPrompt?: string
}

const META_DISMISSAL_RE = /^(none|nothing|n\/a|done|complete|no suggestion|no further|nothing else|all set|looks good)\.?$/i
const ASSISTANT_VOICE_RE = /^(i can |i will |i'll |let me |sure[,!.]|certainly[,!.]|here is |here's |of course[,!.])/i
const META_COMMENTARY_RE = /^(you could ask|you might ask|suggested prompt|next prompt|follow-up prompt|suggestion:|prompt:)/i
const DIRECTED_QUESTION_RE = /^(would you like|do you want|should i |shall i |want me to |can i help)/i
const APOLOGY_RE = /^(sorry|i apologize|i'm sorry|as an ai|i cannot |i can't )/i
const MARKDOWN_STRUCTURE_RE = /^(#{1,6}\s|[-*+]\s|\d+\.\s|>\s)/
const MALFORMED_SLASH_RE = /^\/(?:\s|$|[^a-zA-Z0-9_-])/

/**
 * 过滤模型生成的后续提示词建议。
 * @param raw - 模型返回的原始候选文本。
 * @param options - 长度限制和用于去重的上一条用户提示词。
 * @returns 通过检查的清理后文本，或首条拒绝该建议的规则。
 */
export function filterPromptSuggestion(
  raw: string,
  options: FilterOptions = {},
): FilterResult {
  const maxChars = options.maxChars ?? 120
  const maxWords = options.maxWords ?? 16

  // Rule 1: Reject empty or whitespace-only output.
  const trimmed = raw.trim()
  if (trimmed.length === 0) return { accepted: false, rule: 'empty' }

  // Rule 4: Reject multi-line outputs or fenced code blocks before stripping.
  if (trimmed.includes('\n') || trimmed.includes('\r') || trimmed.includes('```')) {
    return { accepted: false, rule: 'multiline_or_fence' }
  }

  // Rule 9: Reject markdown headings, lists, or blockquotes.
  if (MARKDOWN_STRUCTURE_RE.test(trimmed)) {
    return { accepted: false, rule: 'markdown_structure' }
  }

  // Rule 8: Strip matching surrounding quotes/backticks and reject if empty afterward.
  const stripped = trimmed.replace(/^["'`]+|["'`]+$/g, '').trim()
  if (stripped.length === 0) return { accepted: false, rule: 'empty_after_strip' }

  // Rule 2: Reject meta-dismissals ("none", "done", "nothing else", ...).
  if (META_DISMISSAL_RE.test(stripped)) {
    return { accepted: false, rule: 'meta_dismissal' }
  }

  // Rule 3: Reject overly long or verbose suggestions.
  const wordCount = stripped.split(/\s+/).filter(Boolean).length
  if (stripped.length > maxChars || wordCount > maxWords) {
    return { accepted: false, rule: 'too_long' }
  }

  // Rule 5: Reject assistant-voiced responses ("Let me...", "I can...", "Sure, ...").
  if (ASSISTANT_VOICE_RE.test(stripped)) {
    return { accepted: false, rule: 'assistant_voice' }
  }

  // Rule 6: Reject meta-commentary ("Suggested prompt:", "You could ask...").
  if (META_COMMENTARY_RE.test(stripped)) {
    return { accepted: false, rule: 'meta_commentary' }
  }

  // Rule 7: Reject assistant questions directed at the user ("Would you like...").
  if (DIRECTED_QUESTION_RE.test(stripped)) {
    return { accepted: false, rule: 'directed_question' }
  }

  // Rule 10: Reject apologies / AI disclaimers.
  if (APOLOGY_RE.test(stripped)) {
    return { accepted: false, rule: 'apology_or_refusal' }
  }

  // Rule 11: Reject malformed slash-command hallucinations.
  if (MALFORMED_SLASH_RE.test(stripped)) {
    return { accepted: false, rule: 'malformed_slash_command' }
  }

  // Rule 12: Reject exact duplicate of the previous user prompt.
  if (
    options.previousUserPrompt !== undefined
    && options.previousUserPrompt.trim().toLowerCase() === stripped.toLowerCase()
  ) {
    return { accepted: false, rule: 'duplicate_previous_prompt' }
  }

  return { accepted: true, text: stripped }
}
