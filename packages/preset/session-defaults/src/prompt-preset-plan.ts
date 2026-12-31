/** 说明新会话运行哪些提示词预设，以及各层给出的预设为什么没有运行。不写入会话。 */
import type { Context } from '@deepseek-ai/cordis'
import type { PromptPresetInput, PromptTemplateReason, PromptTemplateStackExplanation } from '@deepseek-ai/dsh-prompt-presets'
import { templatesOf } from './template-source.ts'
import type {
  DefaultsSource, DroppedPromptPreset, ModelRoute, PreviewedPromptPresetReason, ResolvedDefaults, SessionDefaultsPreview, SkippedDefault,
} from './types.ts'

/** 各层给出的提示词预设，从低到高。 */
type PromptPresetContributions = NonNullable<ResolvedDefaults['promptPresets']>['contributions']

/** 新会话的提示词预设。 */
export interface PromptPresetPlan {
  readonly explanation: PromptTemplateStackExplanation
  /** 已保存或作为草稿给出、并且没有停用的预设。 */
  readonly enabled: ReadonlySet<string>
  /** 没有保存或已停用、因此不会运行的预设。 */
  readonly skipped: readonly SkippedDefault[]
}

/**
 * 解析新会话的提示词预设。
 * @param ctx - 服务自己的上下文。
 * @param resolved - 各层的解析结果。
 * @param route - 会话的模型。
 * @param drafts - 代替或补充已保存预设的草稿，以 id 为键。
 * @returns 预设和跳过的预设；没有组合 prompt-presets 时为 undefined。
 */
export function planPromptPresets(
  ctx: Context, resolved: ResolvedDefaults, route: ModelRoute | undefined, drafts: Readonly<Record<string, PromptPresetInput>> = {},
): PromptPresetPlan | undefined {
  const store = ctx.get('promptPresets')
  if (store === undefined) return undefined
  const given = resolved.promptPresets?.contributions ?? []
  const explanation = store.explainNewSession({ route, defaults: templatesOf(resolved), drafts })
  const states = new Map([
    ...store.list().presets.map(({ promptPreset, enabled }) => [promptPreset, enabled] as const),
    ...Object.entries(drafts).map(([id, { enabled }]) => [id, enabled !== false] as const),
  ])
  return {
    explanation,
    enabled: new Set([...states].flatMap(([id, enabled]) => enabled ? [id] : [])),
    skipped: explanation.unusable.map((id): SkippedDefault => {
      const sources = sourcesOfPreset(given, id, 'applied')
      const stored = states.has(id)
      return {
        field: 'promptPresets', value: id, sources, reason: stored ? 'unavailable' : 'not-stored',
        message: `prompt preset "${id}" of ${sources.map(nameOf).join(' and ')} is ${stored ? 'switched off' : 'not stored'}`,
      }
    }),
  }
}

/**
 * 为预览列出运行的和没有运行的提示词预设。
 * @param plan - 新会话的提示词预设。
 * @param resolved - 各层的解析结果。
 * @returns 每个预设和它的全部原因；被更高的层替换的预设也列为没有运行。
 */
export function describePromptPresets(
  plan: PromptPresetPlan, resolved: ResolvedDefaults,
): NonNullable<SessionDefaultsPreview['promptPresets']> {
  const { explanation, enabled } = plan
  const given = resolved.promptPresets?.contributions ?? []
  const reasonsOf = (id: string, reasons: readonly PromptTemplateReason[]): PreviewedPromptPresetReason[] => reasons.flatMap((reason) => {
    return reason === 'match' || reason === 'default' ? [{ kind: reason }] : layerReasons(given, id, 'applied')
  })
  const active = explanation.active.map(({ promptPreset: id, reasons }) => ({ id, reasons: reasonsOf(id, reasons) }))
  const dropped = new Map<string, DroppedPromptPreset>(explanation.dropped.map(({ promptPreset: id, reasons, cause }) =>
    [id, { id, reasons: reasonsOf(id, reasons), cause: cause === 'exclusive' ? cause : 'replaced' }]))
  const running = new Set(active.map(({ id }) => id))
  const overridden = given
    .flatMap(({ effect, value }) => effect === 'overridden' ? value.items : [])
    .filter(id => enabled.has(id) && !running.has(id))
  for (const id of new Set(overridden)) {
    const { reasons = [], cause = 'replaced' as const } = dropped.get(id) ?? {}
    dropped.set(id, { id, reasons: [...reasons, ...layerReasons(given, id, 'overridden')], cause })
  }
  return { active, dropped: [...dropped.values()] }
}

function layerReasons(given: PromptPresetContributions, id: string, effect: 'applied' | 'overridden'): PreviewedPromptPresetReason[] {
  return sourcesOfPreset(given, id, effect).map(source => ({ kind: 'layer', ...source }))
}

/** 给出一个提示词预设的来源，从低到高。 */
function sourcesOfPreset(given: PromptPresetContributions, id: string, wanted: 'applied' | 'overridden'): readonly DefaultsSource[] {
  return given
    .filter(({ effect, value }) => effect === wanted && value.items.includes(id))
    .map(({ scope, via }) => ({ scope, ...via === undefined ? {} : { via } }))
}

function nameOf({ scope, via }: DefaultsSource): string {
  return via === undefined ? `the ${scope.kind} layer` : `scenario kit "${via}"`
}
