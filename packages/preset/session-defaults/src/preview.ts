/** 得出一个假设的新会话的完整结果。不写入任何会话或设置。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type { CapabilityDecision, CapabilityPreviewItem } from '@deepseek-ai/dsh-capability-library'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { ScenarioKitExpansion } from '@deepseek-ai/dsh-scenario-kits'
import type { KitLink } from './kit-link.ts'
import type { DefaultsPlanner, Situation } from './planner.ts'
import { describePromptPresets, planPromptPresets } from './prompt-preset-plan.ts'
import { capabilityOrder, conflictsOf } from './resolve.ts'
import { skippedPermission, usableMode } from './session-values.ts'
import { isGiven } from './settle.ts'
import type {
  ChosenKit, PreviewedCapability, PreviewedCapabilityDecision, ResolvedField, SessionDefaultsPreview, SessionDefaultsPreviewRequest,
  SkippedDefault,
} from './types.ts'

/** 预览需要的服务。 */
interface PreviewTools {
  readonly ctx: Context
  readonly planner: DefaultsPlanner
  readonly kits: KitLink
}

/** 模式或权限在新会话里的值，以及各层的值不能使用的说明。 */
interface PlannedChoice<Value> {
  readonly value: Value
  readonly skipped: readonly SkippedDefault[]
}

/**
 * 预览一个新会话。
 * @param tools - 解析时使用的服务。
 * @param situation - 设置和会话的位置，其中的草稿已经代替了已保存的内容。
 * @param request - 用户在会话里自己选的模型，以及提示词预设、技能和 MCP 服务器开关的草稿。
 * @returns 新会话的完整结果。
 * @throws RemoteError 项目文件中的开关不可用时为 `capability-library/invalid-shared-layer`；开关的草稿不能保存时，
 *   与 `capabilityLibrary.saveLayers` 的错误相同。
 */
export async function previewSession(
  tools: PreviewTools, situation: Situation, request: Pick<SessionDefaultsPreviewRequest, 'route' | 'draftPromptPreset' | 'capabilities'>,
): Promise<SessionDefaultsPreview> {
  const { ctx, planner, kits } = tools
  const { route: picked, draftPromptPreset, capabilities: changes = {} } = request
  const { data: { settings, baseline, kits: expansions }, place: { workspaceId } } = situation
  const current: Readonly<ModelSelection> = picked ?? ctx.agentDefaultModel.currentSelection()
  const plan = await planner.model(situation, { current, recorded: picked !== undefined, applied: {}, baseline })
  const { resolved, route, kit } = plan
  const mode = await plannedMode(ctx, resolved.agentPreset, baseline.agentPreset)
  const permission = plannedPermission(ctx, resolved.permission, baseline.permission)
  const { provider, model, reasoningEffort } = plan.model.write ?? current
  const presets = planPromptPresets(ctx, resolved, route, draftPromptPreset && { [draftPromptPreset.id]: draftPromptPreset.document })
  const expansion = expansionOf(kit, expansions)
  const layers = expansion === undefined ? [] : [kits.capabilityLayer(expansion)]
  const items = await ctx.get('capabilityLibrary')?.previewSession({
    ...workspaceId === undefined ? {} : { workspaceId }, layers, changes, order: capabilityOrder(settings.order),
  })
  const inspected = expansion === undefined
    ? undefined
    : await kits.inspect(expansion, workspaceId, { promptPreset: draftPromptPreset?.id, capabilities: items })
  return {
    session: {
      ...mode.value === undefined ? {} : { agentPreset: mode.value },
      permission: permission.value,
      model: { provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort } },
      startText: resolved.startText?.value ?? '',
    },
    resolved,
    conflicts: conflictsOf(resolved),
    skipped: [...plan.skipped, ...mode.skipped, ...permission.skipped, ...presets?.skipped ?? []],
    ...kit === undefined || inspected === undefined ? {} : { kit: { ...kit, ...inspected } },
    ...presets === undefined ? {} : { promptPresets: describePromptPresets(presets, resolved) },
    ...items === undefined ? {} : { capabilities: items.map(item => capabilityOf(item, kit)) },
  }
}

/** 生效套件的内容。项目文件指定的套件不给出权限，会话记录的内容里也没有权限。 */
function expansionOf(kit: ChosenKit | undefined, expansions: Situation['data']['kits']): ScenarioKitExpansion | undefined {
  const expansion = kit === undefined ? undefined : expansions[kit.id]
  if (expansion === undefined || kit?.fromSharedFile !== true) return expansion
  const { permission: _permission, ...rest } = expansion
  return rest
}

/** 各层的模式不能使用时，新会话使用部署的默认模式。 */
async function plannedMode(
  ctx: Context, field: ResolvedField<string> | undefined, initial: string | undefined,
): Promise<PlannedChoice<string | undefined>> {
  if (field === undefined || !isGiven(field)) return { value: initial, skipped: [] }
  const mode = await usableMode(ctx, field)
  return 'skipped' in mode ? { value: initial, skipped: [mode.skipped] } : { value: mode.id, skipped: [] }
}

/** 只检查权限预设是否存在；写入会话时由它自己进行的检查，例如 Auto 的准入，不在这里预测。 */
function plannedPermission(ctx: Context, field: ResolvedField<string> | undefined, initial: string): PlannedChoice<string> {
  if (field === undefined || !isGiven(field)) return { value: initial, skipped: [] }
  try {
    ctx.permissionPresets.resolve(field.value)
    return { value: field.value, skipped: [] }
  } catch (error) {
    return { value: initial, skipped: [skippedPermission(field, errorMessage(error))] }
  }
}

/** 一项的结果，不含界面从能力库读取的说明、来源和图标。 */
function capabilityOf(item: CapabilityPreviewItem, chosen: ChosenKit | undefined): PreviewedCapability {
  const { kind, name, scope, present, mcpStatus, globalSwitch, globalEnabled, overrides, enabled, decidedBy, overridden } = item
  return {
    kind, name, scope, present, globalEnabled, overrides, enabled,
    ...mcpStatus === undefined ? {} : { mcpStatus },
    ...globalSwitch === undefined ? {} : { globalSwitch },
    decidedBy: decisionOf(decidedBy, chosen),
    overridden: overridden.map(decision => decisionOf(decision, chosen)),
  }
}

/** 预览只提供一个会话层，即生效的套件。 */
function decisionOf(decision: CapabilityDecision, kit: ChosenKit | undefined): PreviewedCapabilityDecision {
  if (decision.by !== 'session-layer') return decision
  return { by: 'kit', kit: kit?.id ?? '' }
}
