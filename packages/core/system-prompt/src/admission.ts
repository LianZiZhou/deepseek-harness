/** System admissions built from captured contributions and committed state. */

import { createMessage } from '@deepseek-ai/dsh-llm'
import type { SystemMessage, SystemPromptSectionState, TextBlock } from '@deepseek-ai/dsh-llm'
import { lineAdditions } from './additions.ts'
import type { SectionAddition } from './additions.ts'
import type { CommittedSection, SectionAdmissions } from './projection.ts'

/** Persona prefix name for deployment defaults and ordinary scoped section overrides. */
export const PERSONA_PREFIX_SECTION = 'deployment:persona-prefix'

/** Captured instruction text, distinct from a source's retirement notice. */
export type RenderedSection =
  | (CommittedSection & {
    readonly kind: 'active'
    readonly replacement: string | undefined
    readonly complete: boolean
  })
  | {
    readonly kind: 'retired'
    readonly name: string
    readonly order: number
    readonly notice: string
    readonly complete: boolean
  }

/** Operation that brings committed state to the captured contributions. */
export type SystemAdmission =
  | { readonly kind: 'append'; readonly messages: readonly SystemMessage[] }
  | { readonly kind: 'rebuild'; readonly message: SystemMessage }

interface MessageParts {
  readonly content: TextBlock[]
  readonly sections: SystemPromptSectionState[]
}

function parts(): MessageParts {
  return { content: [], sections: [] }
}

/** Each complete contribution or notice occupies one trimmed text block; adapters own separators. */
function appendText(target: MessageParts, text: string): number {
  const index = target.content.length
  target.content.push({ type: 'text', text: text.trim() })
  return index
}

function appendSection(target: MessageParts, section: CommittedSection, notice?: string): void {
  const noticeIndex = notice !== undefined && notice.length > 0 ? [appendText(target, notice)] : undefined
  target.sections.push({
    name: section.name,
    order: section.order,
    state: 'active',
    contentIndex: appendText(target, section.text),
    ...noticeIndex === undefined ? {} : { noticeIndex },
  })
}

/** Longest quoted line that locates an insertion. */
const ANCHOR_LENGTH = 80

/** Tell the model where the lines that follow belong in the earlier instructions. */
function additionNotice(name: string, earlier: readonly string[], line: number): string {
  if (line === earlier.length) return `The following is added at the end of the earlier instructions from ${name}, which still apply.`
  // A line without letters or digits, such as a closing brace, does not identify a place.
  const anchor = earlier.slice(0, line).findLast(text => /[\p{L}\p{N}]/u.test(text))?.trim()
  if (anchor === undefined) return `The following is added at the beginning of the earlier instructions from ${name}, which still apply.`
  const characters = Array.from(anchor)
  const quoted = characters.length > ANCHOR_LENGTH
    ? `starting with "${characters.slice(0, ANCHOR_LENGTH).join('')}"`
    : `"${anchor}"`
  return `The following is added below the line ${quoted} in the earlier instructions from ${name}, which still apply.`
}

/** Publish only inserted lines; without any, the record updates the committed order and sends no text. */
function appendAdditions(
  target: MessageParts, committed: CommittedSection, order: number, additions: readonly SectionAddition[],
): void {
  const earlier = committed.text.split('\n')
  const noticeIndex: number[] = []
  const records = additions.map(({ line, text }) => {
    noticeIndex.push(appendText(target, additionNotice(committed.name, earlier, line)))
    // Blank edge lines are part of the insertion, so the block is not trimmed.
    return { line, contentIndex: target.content.push({ type: 'text', text }) - 1 }
  })
  target.sections.push({
    name: committed.name, order, state: 'extended', additions: records,
    ...noticeIndex.length === 0 ? {} : { noticeIndex },
  })
}

function appendRetirement(target: MessageParts, section: Extract<RenderedSection, { kind: 'retired' }>): void {
  target.sections.push({
    name: section.name,
    state: 'retired',
    noticeIndex: [appendText(target, section.notice)],
  })
}

function supersession(complete: boolean, hasInstructions: boolean): string {
  if (!hasInstructions) return 'From this point onward, none of the earlier system-prompt sections apply.'
  if (complete) return 'From this point onward, the following complete system prompt replaces all earlier system-prompt sections.'
  return 'From this point onward, the following system-prompt sections replace all earlier system-prompt sections.'
}

/**
 * Reject contributions that cannot be attributed to one named source.
 * @param sections - normalized contributions from one assembly.
 */
export function assertDistinctSections(sections: readonly RenderedSection[]): void {
  const names = new Set<string>()
  for (const section of sections) {
    if (section.name.length === 0) throw new Error('assembled prompt section name must be nonempty')
    if (names.has(section.name)) throw new Error(`duplicate assembled prompt section "${section.name}"`)
    names.add(section.name)
  }
}

/**
 * Select the contributions a frozen prompt still admits.
 * @param state - committed sections at the time of comparison.
 * @param sections - normalized contributions from one assembly.
 * @param completeOverride - whether a finalizer replaced the full presentation.
 * @param liveNames - sections whose changes a frozen prompt admits.
 * @returns the changed live sections, every section when a complete prompt has one, or none.
 */
export function releasedSections(
  state: SectionAdmissions,
  sections: readonly RenderedSection[],
  completeOverride: boolean,
  liveNames: ReadonlySet<string>,
): readonly RenderedSection[] {
  const previous = new Map(state.sections.map(section => [section.name, section.text]))
  const changed = sections.filter(section => liveNames.has(section.name) && (section.kind === 'retired'
    ? previous.has(section.name)
    : section.text !== (previous.get(section.name) ?? '')))
  if (changed.length === 0) return []
  // A complete prompt is admitted as a whole, so its other pending changes accompany the live one.
  return completeOverride || state.complete || sections.some(section => section.complete) ? sections : changed
}

/**
 * Compare captured source values with the committed state.
 * @param state - committed sections at the time of comparison.
 * @param sections - normalized, distinctly named contributions from one assembly.
 * @param completeOverride - whether a finalizer replaced the full presentation.
 * @param routeChanged - whether the step's provider or model differs from the previous request header.
 * @returns append deltas or one rebuilt head; none once the same contributions are committed.
 */
export function assembleSystemAdmission(
  state: SectionAdmissions,
  sections: readonly RenderedSection[],
  completeOverride = false,
  routeChanged = false,
): SystemAdmission {
  const previous = new Map(state.sections.map(section => [section.name, section]))
  const eligibleSections = sections.filter(section => section.kind !== 'retired' || previous.has(section.name))

  const complete = completeOverride || sections.some(section => section.complete)
  if (state.needsRebuild) {
    return { kind: 'rebuild', message: rebuildSystemPrompt(previous, eligibleSections, complete) }
  }

  const updates: RenderedSection[] = []
  for (const section of eligibleSections) {
    const committed = previous.get(section.name)
    if (section.kind === 'retired') {
      updates.push(section)
      continue
    }
    if (committed === undefined) {
      if (complete || section.text.length > 0) updates.push(section)
      continue
    }
    if (committed.text !== section.text || committed.order !== section.order) updates.push(section)
  }

  // Model switches rewrite the system head directly rather than appending a
  // replacement notice for `deployment:persona-prefix` or a complete-prompt change.
  const personaPrefixChanged = updates.some(section => section.name === PERSONA_PREFIX_SECTION)
  if (routeChanged && (personaPrefixChanged || complete !== state.complete || (complete && updates.length > 0))) {
    return { kind: 'rebuild', message: rebuildSystemPrompt(previous, eligibleSections, complete) }
  }

  if (complete !== state.complete) {
    return { kind: 'append', messages: [replaceSystemPrompt(state, eligibleSections, complete)] }
  }
  if (updates.length === 0) return { kind: 'append', messages: [] }

  if (complete) {
    const message = extendCompletePrompt(state, eligibleSections) ?? replaceSystemPrompt(state, eligibleSections, complete)
    return { kind: 'append', messages: [message] }
  }

  const result = parts()
  for (const section of updates) {
    if (section.kind === 'retired') {
      appendRetirement(result, section)
      continue
    }
    const committed = previous.get(section.name)
    if (committed === undefined || committed.text === section.text) {
      // New sections and order-only updates need no replacement notice.
      appendSection(result, section)
      continue
    }

    // A blank replacement notice declares that each version of the text is read whole.
    if (committed.order === section.order && committed.text !== '' && section.replacement !== '') {
      const additions = lineAdditions(committed.text, section.text)
      if (additions !== undefined) {
        appendAdditions(result, committed, section.order, additions)
        continue
      }
    }

    let notice = section.replacement
    if (notice === undefined) {
      notice = section.text.length === 0
        ? `The earlier instructions from ${section.name} no longer apply.`
        : `The following replaces the earlier instructions from ${section.name}.`
    }
    appendSection(result, section, notice)
  }
  return { kind: 'append', messages: [createMessage({
    role: 'system',
    content: result.content,
    source: { kind: 'system-prompt', sections: result.sections },
  })] }
}

/**
 * Extend a complete prompt whose earlier text all remains, in the same sequence.
 * New sections are published whole and extended sections by their inserted lines.
 * @returns the additions, or undefined when anything was removed, rewritten, or moved.
 */
function extendCompletePrompt(state: SectionAdmissions, contributions: readonly RenderedSection[]): SystemMessage | undefined {
  const committed = [...state.sections].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : 1))
  const result = parts()
  let kept = 0
  for (const section of contributions) {
    if (section.kind === 'retired') return undefined
    const earlier = committed[kept]
    if (earlier?.name !== section.name) {
      // A committed name out of sequence leaves `kept` short of the committed count below.
      appendSection(result, section)
      continue
    }
    kept++
    if (earlier.text === section.text) {
      // Finalized sections are numbered by position, so an insertion renumbers the ones after it.
      if (earlier.order !== section.order) appendAdditions(result, earlier, section.order, [])
      continue
    }
    if (earlier.text === '') {
      appendSection(result, section)
      continue
    }
    const additions = lineAdditions(earlier.text, section.text)
    if (additions === undefined) return undefined
    appendAdditions(result, earlier, section.order, additions)
  }
  if (kept < committed.length) return undefined
  return createMessage({
    role: 'system', content: result.content,
    source: { kind: 'system-prompt', sections: result.sections, complete: true },
  })
}

/** A whole-prompt replacement republishes every active section. */
function replaceSystemPrompt(
  state: SectionAdmissions,
  contributions: readonly RenderedSection[],
  complete: boolean,
): SystemMessage {
  const result = parts()
  if (state.sections.length > 0) {
    appendText(result, supersession(complete, contributions.some(section => section.kind === 'active' && section.text.length > 0)))
  }

  for (const section of contributions) {
    if (section.kind === 'retired') {
      appendRetirement(result, section)
      continue
    }
    if (complete || section.text.length > 0) appendSection(result, section)
  }

  return createMessage({
    role: 'system',
    content: result.content,
    source: { kind: 'system-prompt', sections: result.sections, reset: true, ...complete ? { complete: true } : {} },
  })
}

/** Rebuild only effective instructions; prior notices disappear with the old system nodes. */
function rebuildSystemPrompt(
  previous: ReadonlyMap<string, CommittedSection>,
  eligibleSections: readonly RenderedSection[],
  complete: boolean,
): SystemMessage {
  const result = parts()
  for (const section of eligibleSections) {
    if (section.kind === 'retired') continue
    if (complete || section.text.length > 0 || previous.has(section.name)) appendSection(result, section)
  }
  return createMessage({
    role: 'system', content: result.content,
    source: { kind: 'system-prompt', sections: result.sections, reset: true, ...complete ? { complete: true } : {} },
  })
}
