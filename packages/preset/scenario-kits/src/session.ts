/**
 * The Session-log record of the scenario kit a Session runs, and the `scenarioKit` projection that folds it.
 *
 * The record carries the kit's expansion as it stood when the kit was applied, so a resumed or forked Session keeps
 * the Skill and MCP server lists it ran under even after the stored kit is edited or deleted.
 * @module @deepseek-ai/dsh-scenario-kits/session
 */

import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { ScenarioKitExpansion, ScenarioKitRecord } from './types.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * The Session's scenario kit changed: the kit id and its expansion, or `null` for both when the Session runs no
     * kit from now on. Log-only and accepted at any point.
     */
    'scenario-kit/applied': { kit: string | null; expansion: ScenarioKitExpansion | null }
  }
}

const list = z.object({ mode: z.enum(['only', 'add']), items: z.array(z.string()).readonly() }).readonly()

const expansionSchema: z.ZodType<ScenarioKitExpansion> = z.object({
  chain: z.array(z.string()).readonly(),
  agentPreset: z.string().exactOptional(),
  permission: z.string().exactOptional(),
  model: z.object({ provider: z.string(), model: z.string() }).readonly().exactOptional(),
  reasoningEffort: z.string().exactOptional(),
  startText: z.object({ mode: z.enum(['replace', 'append']), text: z.string() }).readonly().exactOptional(),
  promptTemplates: z.array(z.string()).readonly(),
  skills: list.exactOptional(),
  mcp: list.exactOptional(),
}).readonly()

const recordSchema: z.ZodType<ScenarioKitRecord> = z.object({
  kit: z.union([z.string(), z.null()]),
  expansion: z.union([expansionSchema, z.null()]),
  chosen: z.boolean(),
}).readonly()

const NONE: ScenarioKitRecord = { kit: null, expansion: null, chosen: false }

/** The kit a Session runs, advanced by each `scenario-kit/applied` record. */
export const scenarioKitProjectionDefinition = {
  key: 'scenarioKit',
  stateSchema: recordSchema,
  init: () => NONE,
  apply: (state, event) => event.type === 'scenario-kit/applied' ? { kit: event.data.kit, expansion: event.data.expansion, chosen: true } : state,
  wire: { viewSchema: recordSchema, view: state => state },
  stateVersion: 1,
} satisfies ProjectionDefinition<'scenarioKit', ScenarioKitRecord>
