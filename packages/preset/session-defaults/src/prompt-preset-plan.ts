/** 说明各层给出的提示词预设里哪些会在新会话中运行。不写入会话。 */
import type { Context } from '@deepseek-ai/cordis'
import type { PromptPresetInput, PromptTemplateStackExplanation } from '@deepseek-ai/dsh-prompt-presets'
import { templatesOf } from './template-source.ts'
import type { DefaultsSource, ModelRoute, ResolvedDefaults, SkippedDefault } from './types.ts'

/** 新会话的提示词预设。 */
export interface PromptPresetPlan {
  readonly explanation: PromptTemplateStackExplanation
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
  const explanation = store.explainNewSession({ route, defaults: templatesOf(resolved), drafts })
  const known = new Set([...store.list().presets.map(({ promptPreset }) => promptPreset), ...Object.keys(drafts)])
  return {
    explanation,
    skipped: explanation.unusable.map((id): SkippedDefault => {
      const sources = promptPresetSources(resolved, id)
      const stored = known.has(id)
      return {
        field: 'promptPresets', value: id, sources, reason: stored ? 'unavailable' : 'not-stored',
        message: `prompt preset "${id}" of ${sources.map(nameOf).join(' and ')} is ${stored ? 'switched off' : 'not stored'}`,
      }
    }),
  }
}

/**
 * 列出添加一个提示词预设的来源。
 * @param resolved - 各层的解析结果。
 * @param id - 预设 id。
 * @returns 从低到高的来源；没有来源添加它时为空。
 */
export function promptPresetSources({ promptPresets }: ResolvedDefaults, id: string): readonly DefaultsSource[] {
  return promptPresets?.contributions
    .filter(({ effect, value }) => effect === 'applied' && value.items.includes(id))
    .map(({ scope, via }) => ({ scope, ...via === undefined ? {} : { via } })) ?? []
}

function nameOf({ scope, via }: DefaultsSource): string {
  return via === undefined ? `the ${scope.kind} layer` : `scenario kit "${via}"`
}
