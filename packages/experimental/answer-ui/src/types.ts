/**
 * Values the interactive-answers Host and its Client exchange.
 * @module @deepseek-ai/dsh-answer-ui/types
 */
/** Who writes interfaces: the main model (`agent`), a subagent (`subagent`), or the one that the main model chooses each time (`auto`). */
export type Generator = 'auto' | 'agent' | 'subagent'

/** A generated interface as recorded with its tool result, under the `answerUi` key. */
export interface GeneratedUi {
  /** Program text in the `ui` format. */
  readonly source: string
  /** Time from the call to the finished program. */
  readonly elapsedMs: number
}
