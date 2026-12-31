/**
 * The Session-log record of the scenario kit a Session runs, and the `scenarioKit` projection that folds it.
 *
 * The record carries the kit's expansion as it stood when the kit was applied, so a resumed or forked Session keeps
 * the Skill and MCP server lists it ran under even after the stored kit is edited or deleted.
 * @module @deepseek-ai/dsh-scenario-kits/session
 */

import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { ScenarioKitExpansion, ScenarioKitRecord, ScenarioKitState } from './types.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * The Session's scenario kit changed: the kit id and its expansion, or `null` for both when the Session runs no
     * kit from now on. Log-only and accepted at any point.
     *
     * `origin` 说明套件由用户在会话里选择，还是来自默认值。没有 `origin` 的旧记录视为用户选择；
     * 写下它们的版本还把套件的模板记录为会话里手动打开的模板。
     */
    'scenario-kit/applied': { kit: string | null; expansion: ScenarioKitExpansion | null; origin?: 'user' | 'default' }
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

const recordFields = {
  kit: z.union([z.string(), z.null()]),
  expansion: z.union([expansionSchema, z.null()]),
  chosen: z.boolean(),
}

const recordSchema: z.ZodType<ScenarioKitRecord> = z.object(recordFields).readonly()

const stateSchema: z.ZodType<ScenarioKitState> = z.object({ ...recordFields, templateToggles: z.boolean() }).readonly()

const NONE: ScenarioKitState = { kit: null, expansion: null, chosen: false, templateToggles: false }

/** The kit a Session runs, advanced by each `scenario-kit/applied` record. */
export const scenarioKitProjectionDefinition = {
  key: 'scenarioKit',
  stateSchema,
  init: () => NONE,
  apply: (state, event) => {
    if (event.type !== 'scenario-kit/applied') return state
    const { kit, expansion, origin } = event.data
    return { kit, expansion, chosen: origin !== 'default', templateToggles: origin === undefined }
  },
  wire: { viewSchema: recordSchema, view: ({ kit, expansion, chosen }) => ({ kit, expansion, chosen }) },
  stateVersion: 2,
} satisfies ProjectionDefinition<'scenarioKit', ScenarioKitState>
