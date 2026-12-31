/** 用户填写的各层在配置里的格式。 */
import z from '@deepseek-ai/schemastery'
import type { ModelRoute, PromptPresetDefaults, ProviderDefaults, RouteDefaults, SessionDefaults, StartText } from './types.ts'

const routeSchema = z.object({
  provider: z.string().required(),
  model: z.string().required(),
}) as z<ModelRoute>

const modeSchema = z.union([z.const('replace' as const), z.const('append' as const)])

const startTextSchema = z.object({
  mode: modeSchema.default('replace'),
  text: z.string().default(''),
}) as z<StartText>

const promptPresetsSchema = z.object({
  mode: modeSchema.default('append'),
  items: z.array(z.string()).default([]),
}) as z<PromptPresetDefaults>

const routeFields = {
  kit: z.string(),
  agentPreset: z.string(),
  permission: z.string(),
  reasoningEffort: z.string(),
  startText: (startTextSchema as z<StartText | undefined>).default(undefined),
  promptPresets: (promptPresetsSchema as z<PromptPresetDefaults | undefined>).default(undefined),
}

/** 供应商层和模型层的一层值。 */
export const RouteDefaultsSchema = z.object(routeFields) as z<RouteDefaults>

/** 用户层、分组层和工作区层的一层值。 */
export const SessionDefaultsSchema = z.object({
  ...routeFields,
  model: (routeSchema as z<ModelRoute | undefined>).default(undefined),
}) as z<SessionDefaults>

/** 一个供应商自己的值，以及它的各个模型的值。 */
export const ProviderDefaultsSchema = z.object({
  defaults: (RouteDefaultsSchema as z<RouteDefaults | undefined>).default(undefined),
  models: (z.dict(RouteDefaultsSchema) as z<Record<string, RouteDefaults> | undefined>).default(undefined),
}) as z<ProviderDefaults>
