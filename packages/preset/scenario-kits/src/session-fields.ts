/** 把套件指定的会话模式、权限、模型和推理强度写入空白会话。已经开始的会话保持原值。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { errorText } from './errors.ts'
import type { KitReferents } from './referents.ts'
import type { ScenarioKitAgentPresetOutcome, ScenarioKitApplyResult, ScenarioKitExpansion, ScenarioKitFieldOutcome } from './types.ts'

/** 各项设置的结果。 */
export type FieldOutcomes = Pick<ScenarioKitApplyResult, 'agentPreset' | 'permission' | 'model' | 'reasoningEffort'>

/** 写入时用到的服务和检查。 */
export interface FieldWriter {
  readonly ctx: Context
  readonly referents: KitReferents
  /** 会话是否还没有开始第一轮。 */
  readonly isBlank: (agent: Agent) => boolean
}

/**
 * 写入套件指定的各项设置，没有指定的保持原值。
 * @param writer - 写入时用到的服务和检查。
 * @param agent - 会话的 Agent。
 * @param expansion - 套件的展开结果；`null` 表示会话不再使用套件。
 * @returns 每一项的结果。
 */
export async function writeFields(writer: FieldWriter, agent: Agent, expansion: ScenarioKitExpansion | null): Promise<FieldOutcomes> {
  const agentPreset = await writeAgentPreset(writer, agent, expansion?.agentPreset)
  const permission = writePermission(writer, agent, expansion?.permission)
  return { agentPreset, permission, ...await writeModel(writer, agent, expansion) }
}

async function writeAgentPreset(
  { ctx, referents }: FieldWriter, agent: Agent, id: string | undefined,
): Promise<ScenarioKitAgentPresetOutcome> {
  const registry = ctx.get('agentPresets')
  if (id === undefined || registry === undefined) return 'none'
  if (registry.presetForSession(agent.session) === await referents.suppliedPreset(id)) return 'unchanged'
  try {
    await registry.select(agent, id)
    return 'applied'
  } catch (error) {
    if (error instanceof RemoteError && error.code === 'agent-preset/locked') return 'locked'
    throw error
  }
}

function writePermission({ ctx, isBlank }: FieldWriter, agent: Agent, permission: string | undefined): ScenarioKitFieldOutcome {
  const presets = ctx.get('permissionPresets')
  if (permission === undefined || presets === undefined) return 'none'
  if (presets.current(agent.session) === permission) return 'unchanged'
  if (!isBlank(agent)) return 'locked'
  try {
    presets.set(agent.session, permission)
    return 'applied'
  } catch (error) {
    // 权限预设可以在选中时拒绝，例如 Auto 的前提不满足；套件的其余部分仍然应用。
    ctx.logger.warn(`scenario-kits: permission "${permission}" was not applied: ${errorText(error)}`)
    return 'unavailable'
  }
}

async function writeModel(
  { referents, isBlank }: FieldWriter, agent: Agent, expansion: ScenarioKitExpansion | null,
): Promise<Pick<FieldOutcomes, 'model' | 'reasoningEffort'>> {
  const { model: wanted, reasoningEffort: effort } = expansion ?? {}
  const current = agent.model.current()
  const route = wanted ?? current
  const outcomes = (model: ScenarioKitFieldOutcome, reasoningEffort: ScenarioKitFieldOutcome): Pick<FieldOutcomes, 'model' | 'reasoningEffort'> => ({
    model: wanted === undefined ? 'none' : model,
    reasoningEffort: effort === undefined ? 'none' : reasoningEffort,
  })
  if (route === undefined) return outcomes('none', 'unavailable')
  const { provider, model } = route
  const sameModel = current?.provider === provider && current.model === model
  if (sameModel && (effort === undefined || current.reasoningEffort === effort)) return outcomes('unchanged', 'unchanged')
  if (!isBlank(agent)) return outcomes(sameModel ? 'unchanged' : 'locked', 'locked')
  if (!sameModel && await referents.offersModel(route) === false) return outcomes('unavailable', 'unavailable')
  const supported = effort === undefined || await referents.offersEffort(route, effort) !== false
  // 读取目录期间会话可能已经开始第一轮。
  if (!isBlank(agent)) return outcomes(sameModel ? 'unchanged' : 'locked', 'locked')
  if (!sameModel || supported) agent.model.select(selection(provider, model, supported ? effort : undefined))
  return outcomes(sameModel ? 'unchanged' : 'applied', supported ? 'applied' : 'unavailable')
}

function selection(provider: string, model: string, effort: string | undefined): ModelSelection {
  return { provider, model, ...effort === undefined ? {} : { reasoningEffort: brandString<ReasoningEffortId>(effort) } }
}
