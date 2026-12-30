/**
 * The session-log records of which prompt templates a session runs under.
 *
 * Unlike an agent preset, the templates may change at any point in a session:
 * the system prompt is a replaceable surface node, so a switch costs the next
 * step's rendering and nothing else. Recording them is what lets a resumed or
 * forked session rebuild under the templates it actually ran, and the
 * projections are the only source the override reads.
 *
 * `prompt-preset/active` is the record this build writes. `prompt-preset/selected`
 * is the single-preset record earlier builds wrote; it stays readable and folds
 * as a one-element stack whose toggles are unknown.
 *
 * Both are ordinary required events. The envelope's `ignorable` marker exists
 * for event types a build does not know — downstream, out-of-repo ones — and
 * `Session.append` has no way to set it; an in-repo type earns its
 * compatibility by joining `KNOWN_SESSION_EVENT_TYPES` instead.
 *
 * @module @deepseek-ai/dsh-prompt-presets/session
 */

import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { PromptTemplateStack } from './types.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * The session's single prompt preset changed, or was cleared with `null`.
     * Written by earlier builds; read as a one-element template stack.
     */
    'prompt-preset/selected': { promptPreset: string | null }
    /**
     * The session's template stack changed: the ids that apply from the next
     * step, in order, and the hand-made toggles they were resolved from.
     * Log-only and accepted at any point.
     */
    'prompt-preset/active': {
      active: readonly string[]
      manual: { on: readonly string[]; off: readonly string[]; only: boolean }
    }
  }
}

const promptPresetSchema = z.union([z.string(), z.null()])

/** First template the Session runs, advanced by either selection event. */
export const promptPresetProjectionDefinition = {
  key: 'promptPreset',
  stateSchema: promptPresetSchema,
  // No header field: which preset a session runs is never a creation fact,
  // because a blank session's default is stamped as an ordinary selection.
  init: () => null,
  apply: (state, event) => {
    if (event.type === 'prompt-preset/selected') return event.data.promptPreset
    if (event.type === 'prompt-preset/active') return event.data.active[0] ?? null
    return state
  },
  wire: { viewSchema: promptPresetSchema, view: state => state },
  stateVersion: 2,
} satisfies ProjectionDefinition<'promptPreset', string | null>

const idList = z.array(z.string()).readonly()

const promptTemplatesSchema: z.ZodType<PromptTemplateStack> = z.object({
  active: idList,
  manual: z.union([z.object({ on: idList, off: idList, only: z.boolean() }).readonly(), z.null()]),
}).readonly()

/** The state of a Session that recorded no template. */
const EMPTY_STACK: PromptTemplateStack = { active: [], manual: null }

/** Every template the Session runs, in order, with the toggles it was resolved from. */
export const promptTemplatesProjectionDefinition = {
  key: 'promptTemplates',
  stateSchema: promptTemplatesSchema,
  init: () => EMPTY_STACK,
  apply: (state, event) => {
    if (event.type === 'prompt-preset/selected') {
      const id = event.data.promptPreset
      return { active: id === null || id === '' ? [] : [id], manual: null }
    }
    if (event.type === 'prompt-preset/active') return { active: event.data.active, manual: event.data.manual }
    return state
  },
  wire: { viewSchema: promptTemplatesSchema, view: state => state },
  stateVersion: 1,
} satisfies ProjectionDefinition<'promptTemplates', PromptTemplateStack>
