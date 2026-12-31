/** 为会话添加模板的来源，例如新会话默认值和场景套件。 */
import type { Session } from '@deepseek-ai/dsh-session'
import type { AutoSelectModelRoute } from './auto-select.ts'
import type { PromptTemplateDefaults } from './types.ts'

/**
 * 同步读出一个会话应当添加的模板。每次解析会话的模板时都会调用，子代理会话除外。
 * 返回 `pending` 表示来源还不能回答：会话暂时保持已记录的模板，来源必须在得出结果后调用 `refreshSession`。
 * @param session - 会话。
 * @param route - 会话当前的模型。
 * @returns 添加的模板；没有时为 undefined。
 */
export type PromptTemplateDefaultsSource = (
  session: Session, route: AutoSelectModelRoute | undefined,
) => PromptTemplateDefaults | 'pending' | undefined

/** 已登记的来源，按登记次序合并。 */
export class DefaultsSources {
  private readonly sources = new Set<PromptTemplateDefaultsSource>()

  /**
   * 登记一个来源。
   * @param source - 来源。
   * @returns 注销它的函数。
   */
  register(source: PromptTemplateDefaultsSource): () => void {
    this.sources.add(source)
    return () => { this.sources.delete(source) }
  }

  /**
   * 合并全部来源的结果。任何一个来源使用 `replace` 时，合并的结果也是 `replace`。
   * @param session - 会话。
   * @param route - 会话当前的模型。
   * @returns 合并的结果；没有来源添加模板时为 undefined，有来源还不能回答时为 `pending`。
   */
  read(session: Session, route: AutoSelectModelRoute | undefined): PromptTemplateDefaults | 'pending' | undefined {
    let merged: PromptTemplateDefaults | undefined
    for (const source of this.sources) {
      const given = source(session, route)
      if (given === 'pending') return given
      if (given === undefined) continue
      merged = {
        mode: given.mode === 'replace' ? 'replace' : merged?.mode ?? 'append',
        templates: [...merged?.templates ?? [], ...given.templates],
      }
    }
    return merged
  }
}
