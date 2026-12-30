/** Committed system sections and pending compaction recovery folded from the Session log. */

import { z } from 'zod'
import { extendSectionText } from '@deepseek-ai/dsh-llm/message'
import type { SystemMessage, TextBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'

/** Effective instructions contributed by one source. */
export interface CommittedSection {
  readonly name: string
  readonly order: number
  readonly text: string
}

/** Committed system instructions recovered from the Session log. */
export interface SectionAdmissions {
  readonly sections: readonly CommittedSection[]
  readonly complete: boolean
  /**
   * Whether a compaction, a system message without `source.sections`, or an
   * insertion whose earlier instructions are missing still requires a full reset.
   */
  readonly needsRebuild: boolean
}

const stateSchema: z.ZodType<SectionAdmissions> = z.object({
  sections: z.array(z.object({ name: z.string(), order: z.number(), text: z.string() })),
  complete: z.boolean(),
  needsRebuild: z.boolean(),
})

function emptyState(): SectionAdmissions {
  return { sections: [], complete: false, needsRebuild: false }
}

function textAt(message: SystemMessage, index: number): string {
  // Session validates persisted indices; same-process writers construct text-only records.
  return (message.content[index] as TextBlock).text
}

function apply(state: SectionAdmissions, event: SessionEvent): SectionAdmissions {
  // Optional producers extend the event map; this fold only needs their event name.
  const eventType: string = event.type
  if (eventType === 'compaction/summary') {
    return state.needsRebuild ? state : { ...state, needsRebuild: true }
  }
  if (event.type !== 'system/message') return state

  const message = event.data.message
  const source = message.source
  // Earlier releases, format migrations, and importers write whole prompts or placeholders without sections.
  if (source.sections === undefined) return { sections: [], complete: false, needsRebuild: true }
  if (!source.reset && source.sections.length === 0) return state
  const sections = new Map((source.reset ? [] : state.sections).map(section => [section.name, section]))
  let baselineMissing = false
  for (const section of source.sections) {
    const { name } = section
    if (section.state === 'retired') {
      sections.delete(name)
    } else if (section.state === 'active') {
      sections.set(name, { name, order: section.order, text: textAt(message, section.contentIndex) })
    } else {
      // An edited log can lose the message that carried the earlier instructions.
      const committed = sections.get(name)
      const text = committed && extendSectionText(committed.text, section.additions.map(addition => ({
        line: addition.line, text: textAt(message, addition.contentIndex),
      })))
      if (text === undefined) baselineMissing = true
      else sections.set(name, { name, order: section.order, text })
    }
  }
  return {
    sections: [...sections.values()],
    complete: source.complete === true,
    // Only the reset that ends a rebuild is written while one is pending.
    needsRebuild: source.reset ? false : state.needsRebuild || baselineMissing,
  }
}

/** Host-only effective sections, owned by the system-prompt service. */
export const sectionAdmissionsDefinition: ProjectionDefinition<'systemSections', SectionAdmissions> = {
  key: 'systemSections',
  stateVersion: 4,
  stateSchema,
  init: emptyState,
  apply,
}
