/** Client-safe payloads and declaration merges owned by the prompt-preset domain. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Fields every rule carries. */
interface PromptRuleCommon {
  /**
   * Whether this rule participates. Absent means it does — a preset written by
   * hand needs no bookkeeping — while an editor turns a rule off without
   * deleting text its author is still working on.
   */
  readonly enabled?: boolean
}

/** Put text ahead of every section the assembly produced. */
export interface PromptRulePrepend extends PromptRuleCommon {
  /** Discriminant selecting this rule kind. */
  readonly kind: 'prepend'
  /** Exact new section name; absent or empty uses the position-derived name. */
  readonly sectionId?: string
  /** The text, used verbatim. */
  readonly text: string
  /**
   * Interpolate `{{variable}}` references in this text. Defaults to FALSE,
   * inverting the registry default: an unknown reference makes rendering throw,
   * and pasted prose must never be able to fail a turn.
   */
  readonly interpolate?: boolean
}

/** Put text after every section the assembly produced. */
export interface PromptRuleAppend extends PromptRuleCommon {
  /** Discriminant selecting this rule kind. */
  readonly kind: 'append'
  /** Exact new section name; absent or empty uses the position-derived name. */
  readonly sectionId?: string
  /** The text, used verbatim. */
  readonly text: string
  /** Interpolate `{{variable}}` references in this text. Defaults to false. */
  readonly interpolate?: boolean
}

/** Put text immediately after one named section. */
export interface PromptRuleInsert extends PromptRuleCommon {
  /** Discriminant selecting this rule kind. */
  readonly kind: 'insert'
  /**
   * The exact assembled section name to sit behind. A name nothing
   * carries is a warning and the text lands at the end, because a preset whose
   * anchor a composition stopped producing should still say what it says.
   */
  readonly after: string
  /** The text, used verbatim. */
  readonly text: string
  /** Interpolate `{{variable}}` references in this text. Defaults to false. */
  readonly interpolate?: boolean
}

/** Use this text as the whole prompt, keeping only protected sections. */
export interface PromptRuleReplace extends PromptRuleCommon {
  /** Discriminant selecting this rule kind. */
  readonly kind: 'replace'
  /** The text, used verbatim. */
  readonly text: string
  /** Interpolate `{{variable}}` references in this text. Defaults to false. */
  readonly interpolate?: boolean
}

/** Replace the contents of one named section without moving it. */
export interface PromptRuleRewrite extends PromptRuleCommon {
  /** Discriminant selecting this rule kind. */
  readonly kind: 'rewrite'
  /** Exact name of the existing section. */
  readonly section: string
  /** Replacement text for the entire section. */
  readonly text: string
  /** Interpolate `{{variable}}` references in the replacement. Defaults to false. */
  readonly interpolate?: boolean
}

/** Drop sections by exact name. */
export interface PromptRuleRemove extends PromptRuleCommon {
  /** Discriminant selecting this rule kind. */
  readonly kind: 'remove'
  /** Exact assembled section names; a name nothing carries is a warning. */
  readonly sections: readonly string[]
}

/** Rewrite matching text inside the sections that remain. */
export interface PromptRuleSubstitute extends PromptRuleCommon {
  /** Discriminant selecting this rule kind. */
  readonly kind: 'substitute'
  /** Regular-expression source, compiled fresh for each section it touches. */
  readonly pattern: string
  /** Flags drawn from {@link SUBSTITUTE_FLAGS}; sticky and indices flags are refused. */
  readonly flags?: string
  /** `String.prototype.replace` replacement, so capture references work. */
  readonly replacement: string
  /**
   * Restrict to these section names. Absent or empty means every section: a
   * substitution restricted to no section could only ever be a no-op, so there
   * is nothing to distinguish, and a stored document that lost an omitted list
   * to a schema default still means what its author wrote.
   */
  readonly sections?: readonly string[]
}

/** One transform in a preset's ordered stack. */
export type PromptRule =
  | PromptRulePrepend
  | PromptRuleAppend
  | PromptRuleInsert
  | PromptRuleReplace
  | PromptRuleRewrite
  | PromptRuleRemove
  | PromptRuleSubstitute

/** Every rule kind's discriminant. */
export type PromptRuleKind = PromptRule['kind']

/** Which agents an automatic selection applies to. */
export type PromptPresetScope =
  /** An agent whose Session is not a subagent child, including forks and side conversations. */
  | 'main'
  /** An agent whose Session has `origin: 'subagent'`. */
  | 'subagent'

/**
 * When a session selects this preset by itself, from the model it runs.
 *
 * A blank session records the matching preset when its agent is created, and
 * a session whose selection is automatic, the default, or none records it again
 * when its model selection changes. An empty `models` list never matches.
 */
export interface PromptPresetAutoSelect {
  /**
   * Model patterns compared case-insensitively against the whole model id and
   * against the provider-qualified id `<provider>/<model>`; a pattern that
   * matches either form selects. `*` matches any run of characters, including
   * none; every other character is literal.
   */
  readonly models: readonly string[]
  /** Agents the selection applies to; both members mean every agent. */
  readonly scopes: readonly PromptPresetScope[]
}

/**
 * One condition under which a template applies to a session by itself.
 *
 * Every field present must hold; an absent field holds for every model. A
 * selector with no model field matches every model in its scopes. `vendor`,
 * `family`, and `version` are facts of the models.dev catalog entry the
 * session's route resolves to; without a mounted model catalog, or for a route
 * the catalog does not know, a selector that names any of them does not match.
 */
export interface PromptTemplateSelector {
  /** Model maker, the canonical id's prefix such as `anthropic`; compared case-insensitively. */
  readonly vendor?: string
  /**
   * models.dev family or one of its `-`-separated prefixes, such as `claude`
   * (every Claude family) or `claude-haiku`; compared case-insensitively.
   */
  readonly family?: string
  /**
   * Version requirement: a number such as `5` or `5.5`, which matches that
   * version and every version it prefixes (`5` matches `5.5`), or
   * space-separated comparisons that must all hold, such as `>=5 <6`.
   */
  readonly version?: string
  /** Model pattern with the {@link PromptPresetAutoSelect.models} grammar. */
  readonly model?: string
  /** Agents the selector applies to; absent or empty means every agent. */
  readonly scopes?: readonly PromptPresetScope[]
}

/**
 * An ordered transform stack a session applies to its assembled prompt.
 *
 * Several templates can apply to one session at once: every enabled template
 * that matches the session's model, plus those turned on in that session by
 * hand, in ascending `order`. An `exclusive` template that applies runs alone.
 */
export interface PromptPreset {
  /** Display name. */
  readonly name: string
  /** One sentence on what this preset is for. */
  readonly description?: string
  /** Applied in array order, each over the previous rule's result. */
  readonly rules: readonly PromptRule[]
  /** Model patterns and agent scopes that select this preset automatically; absent selects it only by hand. */
  readonly autoSelect?: PromptPresetAutoSelect
  /**
   * Whether the template can apply at all. Absent means it can; `false` keeps
   * it stored while no session runs it, automatically or by hand.
   */
  readonly enabled?: boolean
  /** Position in the global template order, ascending; absent sorts as `0`, and a tie goes to the id that sorts first. */
  readonly order?: number
  /** Whether this template runs alone when it applies; among several, the first in order wins. */
  readonly exclusive?: boolean
  /**
   * Selectors that apply this template automatically, any one sufficing.
   * Joined with the patterns of `autoSelect`; absent or empty with no
   * `autoSelect` applies it only by hand.
   */
  readonly match?: readonly PromptTemplateSelector[]
}

/**
 * The template ids one session turned on or off by hand.
 *
 * With `only`, the session runs exactly the `on` templates and ignores model
 * matching and the deployment default; otherwise `on` joins the matched
 * templates and `off` removes matched ones.
 */
export interface PromptTemplateToggles {
  /** Templates the session runs whatever its model. */
  readonly on: readonly string[]
  /** Templates the session does not run even when its model matches them. */
  readonly off: readonly string[]
  /** Whether the session runs only the `on` templates. */
  readonly only: boolean
}

/** One hand-made change to a session's toggles. */
export type PromptTemplateToggleState =
  /** Run the template whatever the model. */
  | 'on'
  /** Do not run the template even when the model matches it. */
  | 'off'
  /** Drop the hand-made choice, so the model decides. */
  | 'auto'

/** The templates one session runs, as its log records them. */
export interface PromptTemplateStack {
  /** Template ids that apply from the next step, in application order. */
  readonly active: readonly string[]
  /**
   * The session's hand-made toggles; `null` when its last record is a
   * `prompt-preset/selected` event written by an earlier build, which named a
   * single preset without saying whether a person or the model chose it.
   */
  readonly manual: PromptTemplateToggles | null
}

/** 新会话默认值为一个会话添加的模板。 */
export interface PromptTemplateDefaults {
  /** `replace` 不再使用按模型匹配的模板和部署默认模板，`append` 在它们之外添加。 */
  readonly mode: 'replace' | 'append'
  /** 添加的模板 id；应用顺序仍由模板自己的 `order` 决定。 */
  readonly templates: readonly string[]
}

/** 一个模板参与某个会话的原因。 */
export type PromptTemplateReason =
  /** 模板的选择条件匹配会话的模型和用途。 */
  | 'match'
  /** 没有其他模板匹配时使用的部署默认模板。 */
  | 'default'
  /** 由新会话默认值添加。 */
  | 'added'
  /** 由用户在会话里打开。 */
  | 'toggled'

/** 会话运行的一个模板。 */
export interface PromptTemplateStackEntry {
  readonly promptPreset: string
  /** 全部原因，至少一个。 */
  readonly reasons: readonly PromptTemplateReason[]
}

/** 本来会参与、但没有运行的一个模板。 */
export interface DroppedPromptTemplate extends PromptTemplateStackEntry {
  /**
   * `exclusive`：另一个模板独占；`replaced`：新会话默认值替换了它；`off`：用户在会话里关闭了它。
   */
  readonly cause: 'exclusive' | 'replaced' | 'off'
}

/** 一次模板解析的完整结果。 */
export interface PromptTemplateStackExplanation {
  /** 会话运行的模板，按应用顺序。 */
  readonly active: readonly PromptTemplateStackEntry[]
  /** 没有运行的模板和原因。 */
  readonly dropped: readonly DroppedPromptTemplate[]
  /** 新会话默认值添加了、但没有保存或已停用的模板 id。 */
  readonly unusable: readonly string[]
}

/** One variable expansion in a preview section, measured in UTF-16 code units. */
export interface PromptPresetVariableSpan {
  /** Offset of the first code unit. */
  readonly start: number
  /** Offset immediately after the last code unit. */
  readonly end: number
  /** Exact template token, including the braces. */
  readonly token: string
}

/**
 * Why one preset did not do exactly what its author wrote.
 *
 * A warning is a discriminant plus the slots that locate it, never a sentence:
 * product copy is locale-owned, so the client renders the wording and the Host
 * states only what happened. `detail` carries a non-localizable technical
 * fragment — a regular-expression compiler message, a render failure — and is
 * shown verbatim.
 */
export interface PromptPresetWarning {
  /** What happened. */
  readonly code: PromptPresetWarningCode
  /** Index of the rule at fault, when one rule is. */
  readonly rule?: number
  /** Section the warning is about, when it names one. */
  readonly section?: string
  /** Verbatim technical text from an engine, when there is one. */
  readonly detail?: string
  /** Template at fault, when several templates applied together. */
  readonly template?: string
}

/** The closed set of prompt-preset warnings. */
export type PromptPresetWarningCode =
  /** The rule's pattern is not a valid regular expression; the rule was skipped. */
  | 'invalid-pattern'
  /** The rule's pattern exceeds the deployment's length bound; the rule was skipped. */
  | 'pattern-too-long'
  /** The rule names a section this assembly does not contain. */
  | 'unknown-section'
  /** A rule would create a section whose ID is already in use. */
  | 'duplicate-section'
  /** A custom section ID contains whitespace; the creation rule was skipped. */
  | 'invalid-section-id'
  /** The rule's pattern matched nothing in any section it targeted. */
  | 'no-match'
  /** A rule kept a protocol-bearing section the deployment protects. */
  | 'protected-section-kept'
  /** The rules replaced a section another contribution declared complete. */
  | 'complete-section-overridden'
  /** Rendering the transformed prompt would have failed, so the preset was skipped. */
  | 'render-failed'
  /** The session names a preset the roster no longer supplies. */
  | 'unknown-preset'
  /** Every section rendered empty, so the model receives no system prompt. */
  | 'empty-prompt'
  /** A `replace` rule discarded sections that earlier templates in the stack produced. */
  | 'earlier-templates-replaced'

/** One preset as a client reads it. */
export interface PromptPresetRow {
  /** Stable identifier, also the storage key. */
  readonly promptPreset: string
  /** Display name. */
  readonly name: string
  /** One sentence on what this preset is for. */
  readonly description?: string
  /** The transforms, in application order. */
  readonly rules: readonly PromptRule[]
  /** Automatic selection by model and agent scope, when the preset has one. */
  readonly autoSelect?: PromptPresetAutoSelect
  /** Whether the template can apply; `false` when stored disabled. */
  readonly enabled: boolean
  /** Position in the global template order. */
  readonly order: number
  /** Whether the template runs alone when it applies. */
  readonly exclusive: boolean
  /** Automatic selectors, when the template has any. */
  readonly match?: readonly PromptTemplateSelector[]
  /** Where the preset came from; a `deployment` row cannot be deleted. */
  readonly source: PromptPresetSource
  /** Whether a session naming no preset uses this one. */
  readonly isDefault: boolean
}

/** Which layer supplied a preset. */
export type PromptPresetSource = 'deployment' | 'user'

/** Deployment bounds an editor checks before a round trip. */
export interface PromptPresetLimits {
  /** Most presets one deployment stores. */
  readonly maxPresets: number
  /** Most rules one preset carries. */
  readonly maxRules: number
  /** Longest accepted regular-expression source. */
  readonly maxPatternLength: number
  /** Largest accepted rule text, in UTF-8 bytes. */
  readonly maxTextBytes: number
}

/** Everything a picker or editor needs in one read. */
export interface PromptPresetRoster {
  /** Every stored preset, deployment rows first. */
  readonly presets: readonly PromptPresetRow[]
  /** The preset stamped into blank sessions; `''` when none. */
  readonly default: string
  /** Namespace revision to send back as `expectedRevision`. */
  readonly revision: number
  /** Whether this deployment can store a preset at all. */
  readonly writable: boolean
  /** Bounds every write is checked against. */
  readonly limits: PromptPresetLimits
  /** Sections a `replace` keeps and a `remove` or `rewrite` may not target. */
  readonly protectedSections: readonly string[]
}

/** The writable half of a preset. */
export interface PromptPresetInput {
  /** Display name. */
  readonly name: string
  /** One sentence on what this preset is for. */
  readonly description?: string
  /** The transforms, in application order. */
  readonly rules: readonly PromptRule[]
  /** Automatic selection by model and agent scope; absent removes it. */
  readonly autoSelect?: PromptPresetAutoSelect
  /** Whether the template can apply; absent stores it enabled. */
  readonly enabled?: boolean
  /** Position in the global template order; absent stores none, which sorts as `0`. */
  readonly order?: number
  /** Whether the template runs alone when it applies; absent stores `false`. */
  readonly exclusive?: boolean
  /** Automatic selectors; absent removes them. */
  readonly match?: readonly PromptTemplateSelector[]
}

/** One template of a stack preview: a stored id with the document to apply under it. */
export interface PromptPresetStackItem {
  /** Template id, which names the sections its rules create when several apply. */
  readonly promptPreset: string
  /** The document to apply, such as an unsaved draft of that template. */
  readonly document: PromptPresetInput
}

/** One section of a previewed assembly, already rendered. */
export interface PromptPresetPreviewSection {
  /** The section's name in the assembly. */
  readonly name: string
  /** Rendered text: interpolated unless the section declares otherwise. */
  readonly text: string
  /** Variable references that produced non-empty ranges of this text. */
  readonly variables?: readonly PromptPresetVariableSpan[]
  /** Index of the rule that created this section, when one did. */
  readonly fromRule?: number
  /** Template whose rule created this section, in a stack preview. */
  readonly fromTemplate?: string
  /** Whether the deployment protects this section from replacement. */
  readonly protectedSection?: true
}

/** What one candidate would produce for one session, and what it costs. */
export interface PromptPresetPreview {
  /** Sections after the candidate's rules, in final order. */
  readonly sections: readonly PromptPresetPreviewSection[]
  /** `renderPrompt` of those sections — the exact text a step would commit. */
  readonly prompt: string
  /** The same assembly with no preset, section by section. */
  readonly baselineSections: readonly PromptPresetPreviewSection[]
  /** `renderPrompt` of the baseline, for a difference view. */
  readonly baselinePrompt: string
  /** Available section IDs before each rule in the candidate, including disabled rules. */
  readonly ruleSectionNames?: readonly (readonly string[])[]
  /** What the candidate did not do exactly as written. */
  readonly warnings: readonly PromptPresetWarning[]
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    promptPreset: string | null
    promptTemplates: PromptTemplateStack
  }
  interface SessionProjectionMap {
    /** First template the Session runs, or null when it overrides nothing. */
    promptPreset: string | null
    /** Every template the Session runs, in order, with its hand-made toggles. */
    promptTemplates: PromptTemplateStack
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * One session committed a prompt-template selection to its durable log.
     * Consumers invalidate only state derived from that session's prompt.
     * @mode emit
     * @param sessionId - the session whose prompt override changed.
     * @param promptPreset - the first template of the committed selection, or null.
     */
    'prompt-preset/selected'(sessionId: SessionId, promptPreset: string | null): void
    /**
     * One session committed a template stack to its durable log.
     * Emitted together with `prompt-preset/selected`, which carries only the first template.
     * @mode emit
     * @param sessionId - the session whose prompt override changed.
     * @param active - the template ids it runs from the next step, in order.
     */
    'prompt-preset/active'(sessionId: SessionId, active: readonly string[]): void
    /**
     * The stored roster changed: a preset was created, edited, deleted, or the
     * default moved. Payload-free because every consumer re-reads the roster.
     * @mode emit
     */
    'prompt-preset/changed'(): void
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No stored preset carries that id. */
    'prompt-preset/not-found': { readonly promptPreset: string; readonly available: readonly string[] }
    /** The id is already taken. */
    'prompt-preset/exists': { readonly promptPreset: string }
    /** The document is unusable: a bad pattern, bad flags, a bound, or a protected removal. */
    'prompt-preset/invalid': { readonly promptPreset: string; readonly rule?: number; readonly reason: string }
    /** The preset comes from the deployment's composition and is not the user's to delete. */
    'prompt-preset/read-only': { readonly promptPreset: string }
    /** The stored document moved past the revision the caller read. */
    'prompt-preset/conflict': { readonly promptPreset: string; readonly revision: number }
  }
}
