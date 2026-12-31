# Prompt Presets

English | [中文](prompt-presets.zh.md)

The [prompt-presets package](../../packages/preset/prompt-presets) owns the user's own transforms over the assembled system prompt: a named, ordered rule stack a session selects and may switch at any point. It occupies the prompt registry's single final override ([`PromptFinalizer`](system-prompt.md#final-override)), so what a preset produces is what `assemble()` returns. The package [README](../../packages/preset/prompt-presets/README.md) documents configuration, the rule kinds, and the failure policy; this page records the exact cross-package types the wire and its consumers pass.

Source: [`packages/preset/prompt-presets/src/types.ts`](../../packages/preset/prompt-presets/src/types.ts) and [`packages/preset/prompt-presets/src/rules.ts`](../../packages/preset/prompt-presets/src/rules.ts).

## Rules

A preset is its display metadata plus an ordered rule list. Rules apply in array index order and each one sees what the one before it produced, including a section it created; `enabled: false` keeps a rule stored without applying it. Text rules default to `interpolate: false`, inverting the registry default, because an unknown `{{reference}}` makes rendering throw and user-authored prose must never be able to fail a turn.

```ts type-equiv
/**
 * An ordered transform stack a session applies to its assembled prompt.
 *
 * Several templates can apply to one session at once: every enabled template
 * that matches the session's model, plus those turned on in that session by
 * hand, in ascending `order`. An `exclusive` template that applies runs alone.
 */
interface PromptPreset {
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
```

```ts type-equiv
/** One transform in a preset's ordered stack. */
type PromptRule =
  | PromptRulePrepend
  | PromptRuleAppend
  | PromptRuleInsert
  | PromptRuleReplace
  | PromptRuleRewrite
  | PromptRuleRemove
  | PromptRuleSubstitute
```

## Automatic selection

A preset with `autoSelect` applies without a manual selection. A blank session records every match for its model id and agent scope when its agent is created, ahead of an inherited parent preset and the deployment default; a committed model switch re-resolves the session's stack and keeps its hand-made toggles. The [README](../../packages/preset/prompt-presets/README.md#select-by-model-automatically) documents matching and precedence.

```ts type-equiv
/**
 * When a session selects this preset by itself, from the model it runs.
 *
 * A blank session records the matching preset when its agent is created, and
 * a session whose selection is automatic, the default, or none records it again
 * when its model selection changes. An empty `models` list never matches.
 */
interface PromptPresetAutoSelect {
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
```

```ts type-equiv
/** Which agents an automatic selection applies to. */
type PromptPresetScope =
  /** An agent whose Session is not a subagent child, including forks and side conversations. */
  | 'main'
  /** An agent whose Session has `origin: 'subagent'`. */
  | 'subagent'
```

## Template stacks

Several presets can apply to one session at once. A preset's `match` selectors, joined with its `autoSelect` patterns, apply it automatically; `vendor`, `family`, and `version` are judged against the [models.dev catalog](../../packages/llm/model-catalog-models-dev/README.md) entry of the session's route and match nothing without one. The [README](../../packages/preset/prompt-presets/README.md#stack-several-presets) documents ordering, `exclusive`, and section naming.

```ts type-equiv
/**
 * One condition under which a template applies to a session by itself.
 *
 * Every field present must hold; an absent field holds for every model. A
 * selector with no model field matches every model in its scopes. `vendor`,
 * `family`, and `version` are facts of the models.dev catalog entry the
 * session's route resolves to; without a mounted model catalog, or for a route
 * the catalog does not know, a selector that names any of them does not match.
 */
interface PromptTemplateSelector {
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
```

A session's log records its stack as a `prompt-preset/active` event; the `promptTemplates` projection folds it, and reads a `prompt-preset/selected` record of an earlier build as a one-element stack with `manual: null`. `toggle` and `resetToggles` change the toggles, and `previewStack` previews an ordered list of documents.

```ts type-equiv
/** One hand-made change to a session's toggles. */
type PromptTemplateToggleState =
  /** Run the template whatever the model. */
  | 'on'
  /** Do not run the template even when the model matches it. */
  | 'off'
  /** Drop the hand-made choice, so the model decides. */
  | 'auto'
```

```ts type-equiv
/**
 * The template ids one session turned on or off by hand.
 *
 * With `only`, the session runs exactly the `on` templates and ignores model
 * matching and the deployment default; otherwise `on` joins the matched
 * templates and `off` removes matched ones.
 */
interface PromptTemplateToggles {
  /** Templates the session runs whatever its model. */
  readonly on: readonly string[]
  /** Templates the session does not run even when its model matches them. */
  readonly off: readonly string[]
  /** Whether the session runs only the `on` templates. */
  readonly only: boolean
}
```

```ts type-equiv
/** The templates one session runs, as its log records them. */
interface PromptTemplateStack {
  /** Template ids that apply from the next step, in application order. */
  readonly active: readonly string[]
  /**
   * The session's hand-made toggles; `null` when its last record is a
   * `prompt-preset/selected` event written by an earlier build, which named a
   * single preset without saying whether a person or the model chose it.
   */
  readonly manual: PromptTemplateToggles | null
}
```

```ts type-equiv
/** One template of a stack preview: a stored id with the document to apply under it. */
interface PromptPresetStackItem {
  /** Template id, which names the sections its rules create when several apply. */
  readonly promptPreset: string
  /** The document to apply, such as an unsaved draft of that template. */
  readonly document: PromptPresetInput
}
```

Another plugin can add presets to a top-level session through `registerDefaultsSource`; [session defaults](../../packages/preset/session-defaults/README.md) and [scenario kits](../../packages/preset/scenario-kits/README.md) do. The [README](../../packages/preset/prompt-presets/README.md#add-presets-from-another-plugin) documents when a source is read and how its presets combine with the matching ones.

```ts type-equiv
/** 新会话默认值为一个会话添加的模板。 */
interface PromptTemplateDefaults {
  /** `replace` 不再使用按模型匹配的模板和部署默认模板，`append` 在它们之外添加。 */
  readonly mode: 'replace' | 'append'
  /** 添加的模板 id；应用顺序仍由模板自己的 `order` 决定。 */
  readonly templates: readonly string[]
}
```

```ts type-equiv
/** 一次模板解析的完整结果。 */
interface PromptTemplateStackExplanation {
  /** 会话运行的模板，按应用顺序。 */
  readonly active: readonly PromptTemplateStackEntry[]
  /** 没有运行的模板和原因。 */
  readonly dropped: readonly DroppedPromptTemplate[]
  /** 新会话默认值添加了、但没有保存或已停用的模板 id。 */
  readonly unusable: readonly string[]
}
```

## Warnings

Everything a preset could not do exactly as written travels as a discriminant plus the rule or section that located it, never as a sentence: product copy is locale-owned, so a client renders the wording from the code. `detail` carries only non-localizable engine text, such as a regular-expression compiler message, and is shown verbatim.

```ts type-equiv
/**
 * Why one preset did not do exactly what its author wrote.
 *
 * A warning is a discriminant plus the slots that locate it, never a sentence:
 * product copy is locale-owned, so the client renders the wording and the Host
 * states only what happened. `detail` carries a non-localizable technical
 * fragment — a regular-expression compiler message, a render failure — and is
 * shown verbatim.
 */
interface PromptPresetWarning {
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
```

## Wire payloads

`PromptPresetRoster` is what one editor or picker reads in a single call: every stored preset, the effective default, the entry `revision` to fence a later write with, and the bounds and protections this deployment enforces, so an editor can refuse before a round trip.

```ts type-equiv
/** Everything a picker or editor needs in one read. */
interface PromptPresetRoster {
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
```

```ts type-equiv
/** One preset as a client reads it. */
interface PromptPresetRow {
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
```

```ts type-equiv
/** The writable half of a preset. */
interface PromptPresetInput {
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
```

## Preview

Preview assembles the baseline without a preset and the candidate in the same session scope. Both use the finalizer that a live step would select. Per-rule section IDs are reported only if the preset finalizer ran the candidate. A preview neither changes the selection nor writes to the session.

```ts type-equiv
/** What one candidate would produce for one session, and what it costs. */
interface PromptPresetPreview {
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
```

```ts type-equiv
/** One section of a previewed assembly, already rendered. */
interface PromptPresetPreviewSection {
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
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxpromptpresets--promptpresetstore"></a>

### `ctx.promptPresets` — `PromptPresetStore`

Store of the user's prompt presets, and the prompt registry's final override.

It owns one data set with create, read, update, delete, and selection; it neither arbitrates providers nor executes work, so `Store` is the honest role. The override it installs is global and unscoped: per-session behavior comes from reading each assembly's own session, which covers agents created before this plugin loaded and needs no per-agent bookkeeping.

```ts cordis-catalog
/**
 * 登记一个为会话添加模板的来源。已有会话在模型、模板或 {@link refreshSession} 触发下一次解析时才使用它；
 * 注销也不重新解析，因此关闭应用时不会改写会话记录。
 * @param source - 同步读出一个会话应当添加的模板。
 * @returns 注销它的函数。
 */
registerDefaultsSource(source: PromptTemplateDefaultsSource): () => void

/**
 * 来源的结果变化后，重新解析一个会话的模板；结果不同时写入会话记录。
 * @param session - 会话；没有运行中的 Agent 时不做任何事。
 * @returns 解析完成时兑现。
 */
async refreshSession(session: Session): Promise<void>

/**
 * 解析一个假设的新顶层会话会运行的模板，不读写任何会话。
 * @param request - 会话的模型、添加的模板，以及代替已保存内容的草稿。
 * @returns 运行和没有运行的模板，以及各自的原因。
 */
explainNewSession(request: NewSessionTemplatesRequest): PromptTemplateStackExplanation

/**
 * Every stored preset plus the effective default and this deployment's bounds.
 * @returns the roster one editor or picker reads in a single call.
 */
@Remote('list') list(): PromptPresetRoster

/**
 * Store a new preset under an unused id.
 * @param promptPreset - the id to create, matching {@link PRESET_ID}.
 * @param document - the preset's writable half.
 * @returns the stored row.
 * @throws {RemoteError} `prompt-preset/invalid`, `prompt-preset/exists`, or `prompt-preset/conflict`.
 */
@Remote('create') async create(promptPreset: string, document: PromptPresetInput): Promise<PromptPresetRow>

/**
 * Replace one stored preset's document wholesale.
 * @param promptPreset - the id to update.
 * @param document - the preset's writable half.
 * @param expectedRevision - the roster `revision` the caller read, when fencing.
 * @returns the stored row.
 * @throws {RemoteError} `prompt-preset/not-found`, `prompt-preset/invalid`, or `prompt-preset/conflict`.
 */
@Remote('update') async update( promptPreset: string, document: PromptPresetInput, expectedRevision?: number, ): Promise<PromptPresetRow>

/**
 * Delete one locally stored preset, clearing a default that named it.
 * @param promptPreset - the id to delete.
 * @throws {RemoteError} `prompt-preset/not-found`, `prompt-preset/read-only`, or `prompt-preset/conflict`.
 */
@Remote('deletePreset') async deletePreset(promptPreset: string): Promise<void>

/**
 * Choose the preset sessions that name none will use.
 * @param promptPreset - the id to make default; `''` clears it.
 * @throws {RemoteError} `prompt-preset/not-found` or `prompt-preset/conflict`.
 */
@Remote('setDefault') async setDefault(promptPreset: string): Promise<void>

/**
 * Set the global template order in one write.
 * @param promptPresets - template ids in their new order; each gets its position as `order`, and unnamed templates keep theirs.
 * @param expectedRevision - the roster `revision` the caller read, when fencing.
 * @throws {RemoteError} `prompt-preset/not-found`, `prompt-preset/invalid` for a repeated id, or `prompt-preset/conflict`.
 */
@Remote('reorder') async reorder(promptPresets: readonly string[], expectedRevision?: number): Promise<void>

/**
 * Make one session run exactly one template, or none, at any point in that session.
 *
 * The choice is recorded as toggles with `only` set, so model matching and
 * the deployment default no longer add templates until {@link toggle} with
 * `auto` or {@link resetToggles} hands the choice back to the model.
 * There is no blank-session lock: an agent preset is locked because swapping
 * tools would strand logged tool calls, while the system prompt is a
 * replaceable surface node the next step re-renders.
 * @param agent - the session's live agent, resolved from the wire identity.
 * @param promptPreset - the template to run, or `null` to override nothing.
 * @returns the first template the session runs, or `null`.
 * @throws {RemoteError} `prompt-preset/not-found` when the roster has no such id, `prompt-preset/invalid` when it is disabled.
 */
@Remote('select') async select(agent: Agent, promptPreset: string | null): Promise<string | null>

/**
 * Turn one template on or off in one session, or hand it back to the model.
 * @param agent - the session's live agent, resolved from the wire identity.
 * @param promptPreset - the template to toggle.
 * @param state - `on` runs it whatever the model, `off` suppresses it, `auto` drops the hand-made choice.
 * @returns the session's stack from the next step.
 * @throws {RemoteError} `prompt-preset/not-found` when the roster has no such id, `prompt-preset/invalid` when turning a disabled one on.
 */
@Remote('toggle') async toggle(agent: Agent, promptPreset: string, state: PromptTemplateToggleState): Promise<PromptTemplateStack>

/**
 * Drop every hand-made toggle of one session, so its model alone decides.
 * @param agent - the session's live agent, resolved from the wire identity.
 * @returns the session's stack from the next step.
 */
@Remote('resetToggles') async resetToggles(agent: Agent): Promise<PromptTemplateStack>

/**
 * What one candidate preset would produce for one live session.
 *
 * It runs the real assembly for that agent's own scope, so the preview shows
 * the same sections, tool guidance, and resolved variables a step would, and
 * marks the assembly `preview` so no listener records a route from it.
 * The candidate is a document rather than a stored id, so an editor previews
 * the draft in front of the person instead of making them save first.
 * @param agent - the session whose composition to preview against.
 * @param document - the candidate, or `null` for the untransformed prompt.
 * @param signal - cancels assembly or stops before applying the candidate.
 * @returns the rendered sections, the final prompt, and the baseline to compare.
 */
@Remote('preview') async preview( agent: Agent, document: PromptPresetInput | null, signal: AbortSignal, ): Promise<PromptPresetPreview>

/**
 * What a stack of templates would produce for one live session.
 *
 * The same assembly as {@link preview}, with every template applied in the
 * given order. Each created section names the template and rule that made
 * it, and each warning names its template; `ruleSectionNames` is reported
 * only for a stack of one.
 * @param agent - the session whose composition to preview against.
 * @param stack - the templates in application order, such as drafts in front of the person;
 *   `null` previews the stack the session currently runs.
 * @param signal - cancels assembly or stops before applying the stack.
 * @returns the rendered sections, the final prompt, and the baseline to compare.
 */
@Remote('previewStack') async previewStack( agent: Agent, stack: readonly PromptPresetStackItem[] | null, signal: AbortSignal, ): Promise<PromptPresetPreview>
```

Types: [Agent](core.md) · [Session](session.md)

Source: [`packages/preset/prompt-presets/src/index.ts`](../../packages/preset/prompt-presets/src/index.ts)

<a id="ctxscenariokits--scenariokitstore"></a>

### `ctx.scenarioKits` — `ScenarioKitStore`

Store of the user's scenario kits and the service that applies them to Sessions.

Writes go through the settings forms into the active profile's patch, the way prompt presets are stored. Applying a kit is serialized per Session.

```ts cordis-catalog
/**
 * 由另一个插件决定新会话的默认套件。登记期间本包不再为新会话应用项目的默认套件，也不向会话提供模板；
 * 会话的模式、权限、模型和模板都由驱动方写入。各工作区在本机的默认套件改由驱动方保存。
 * @param driver - 驱动方提供的操作。
 * @returns 驱动方使用的操作；调用其中的 `dispose` 收回控制。
 * @throws Error 已经有驱动方时。
 */
driveDefaults(driver: DefaultKitDriver): DrivenKits

/**
 * Every stored kit with its expansion and missing referents, and a project's default kit.
 * @param request - the project, when any.
 * @returns the roster.
 * @throws RemoteError `scenario-kit/unknown-workspace` or `scenario-kit/invalid-shared-default`.
 */
@Remote('list') async list(request: ScenarioKitListRequest): Promise<ScenarioKitRoster>

/**
 * One stored kit.
 * @param kit - the kit id.
 * @param workspaceId - the project whose Skills and MCP servers count as present, when any.
 * @returns the row.
 * @throws RemoteError `scenario-kit/not-found`.
 */
@Remote('get') async get(kit: string, workspaceId?: WorkspaceId): Promise<ScenarioKitRow>

/**
 * 按保存时的规则校验草稿，返回应用时的资源顺序，不改动配置或会话。
 * @param kit - 套件标识符。
 * @param document - 暂存的完整套件。
 * @param request - 与套件列表相同的项目范围。
 * @returns 展开结果和缺失资源。
 * @throws RemoteError `scenario-kit/invalid` 或 `scenario-kit/unknown-workspace`。
 */
@Remote('preview') async preview(kit: string, document: ScenarioKit, request: ScenarioKitListRequest): Promise<ScenarioKitPreview>

/**
 * Create a kit or replace a stored one wholesale.
 * @param kit - the kit id, matching `KIT_ID`.
 * @param document - the kit document.
 * @param expectedRevision - the roster `revision` the caller read, when fencing.
 * @returns the stored row.
 * @throws RemoteError `scenario-kit/invalid`, `scenario-kit/read-only`, or `scenario-kit/conflict`.
 */
@Remote('save') async save(kit: string, document: ScenarioKit, expectedRevision?: number): Promise<ScenarioKitRow>

/**
 * Delete one user kit and clear every private default that names it, including those a defaults driver stores.
 * @param kit - the kit id.
 * @throws RemoteError `scenario-kit/not-found`, `scenario-kit/read-only`, `scenario-kit/in-use`, or `scenario-kit/conflict`.
 */
@Remote('deleteKit') async deleteKit(kit: string): Promise<void>

/**
 * Set or clear a project's default kit in one layer. A new top-level Session of the project starts with the default.
 * @param request - Workspace, kit or `null`, and layer.
 * @throws RemoteError `scenario-kit/unknown-workspace`, `scenario-kit/not-found`, or `scenario-kit/read-only`.
 */
@Remote('setProjectDefault') async setProjectDefault(request: ScenarioKitProjectDefaultRequest): Promise<void>

/**
 * Render kits as a YAML exchange document; each kit's ancestors are included so the document imports on its own.
 * @param kits - the kits to export; empty exports every kit.
 * @returns the YAML text.
 * @throws RemoteError `scenario-kit/not-found`.
 */
@Remote('exportYaml') exportYaml(kits: readonly string[]): string

/**
 * Store the kits of a YAML exchange document. A kit is skipped when its fields are invalid, its id belongs to a
 * deployment kit, it is already stored and `replace` is off, or its references cannot resolve. Imported kits
 * may name referents this deployment does not supply; the report lists them and such kits cannot be applied.
 * @param request - the document and the replace choice.
 * @returns the report.
 * @throws RemoteError `scenario-kit/invalid-import`, `scenario-kit/read-only`, or `scenario-kit/conflict`.
 */
@Remote('importYaml') async importYaml(request: ScenarioKitImportRequest): Promise<ScenarioKitImportReport>

/**
 * The kit one Session runs and the project default of its Workspace.
 * @param agent - the Session's live Agent, resolved from the wire identity.
 * @returns the state.
 */
@Remote('sessionState') async sessionState(agent: Agent): Promise<ScenarioKitSessionState>

/**
 * Apply a kit to one Session, or clear it with `null`. The Session records the kit and its expansion; a blank
 * Session is composed under the kit's Agent preset and takes its permission, model, and reasoning effort; the kit's
 * prompt templates replace the previous kit's beside the matched ones; the Skill and MCP server lists replace the
 * previous kit's Session layer. A Session that has started keeps its Agent
 * preset, permission, model, and effort, and its model is told which listed items changed. A model or effort the
 * provider does not offer is skipped and reported in the result.
 * @param agent - the Session's live Agent, resolved from the wire identity.
 * @param kit - the kit id, or `null`.
 * @returns what was applied.
 * @throws RemoteError `scenario-kit/not-found`, or `scenario-kit/missing-referent` before anything is recorded.
 */
@Remote('apply') apply(agent: Agent, kit: string | null): Promise<ScenarioKitApplyResult>
```

Types: [Agent](core.md) · [WorkspaceId](workspace.md)

Source: [`packages/preset/scenario-kits/src/index.ts`](../../packages/preset/scenario-kits/src/index.ts)

<a id="ctxsessiondefaults--sessiondefaultsservice"></a>

### `ctx.sessionDefaults` — `SessionDefaultsService`

保存分层默认值，并把它们应用到还没有开始第一轮的顶层会话。

```ts cordis-catalog
/**
 * 读取设置页需要的全部 Host 数据。
 * @returns 当前设置、版本、基线值、套件和分组。
 */
@Remote('read') read(): Promise<SessionDefaultsView>

/**
 * 用编辑后的内容替换全部层。scenario-kits 保存的各工作区的本机默认套件随之移入这里。
 * @param request - 新的设置，以及编辑所依据的版本。
 * @returns 保存之后的内容。
 * @throws RemoteError `session-defaults/invalid`、`session-defaults/conflict` 或 `session-defaults/read-only`。
 */
@Remote('save') async save(request: SessionDefaultsSaveRequest): Promise<SessionDefaultsView>

/**
 * 得出一个新会话的完整结果，不写入任何会话或设置。请求中的草稿代替已保存的内容，按保存时的规则校验。
 * 供应商没有及时回答时，结果中的模型暂时保持原样；得到回答后会发出 `session-defaults/changed`。
 * @param request - 新会话的位置、用户自己选的模型和套件，以及草稿，包括技能和 MCP 服务器的开关。
 * @returns 会话得到的值和每个值的来源、冲突、生效的套件、提示词预设，以及全部技能和 MCP 服务器。
 * @throws RemoteError `session-defaults/invalid`、`session-defaults/unknown-workspace`、`scenario-kit/invalid`、
 *   `capability-library/invalid-shared-layer`、`capability-library/unknown-group`、`capability-library/unknown-workspace`
 *   或 `capability-library/invalid-name`。
 */
@Remote('preview') async preview(request: SessionDefaultsPreviewRequest): Promise<SessionDefaultsPreview>
```

Source: [`packages/preset/session-defaults/src/index.ts`](../../packages/preset/session-defaults/src/index.ts)

<a id="prompt-preset-events"></a>

### `prompt-preset/*` events

<a id="prompt-presetactive--emit"></a>

#### `prompt-preset/active` — emit

One session committed a template stack to its durable log. Emitted together with `prompt-preset/selected`, which carries only the first template.

```ts cordis-catalog
/**
 * One session committed a template stack to its durable log.
 * Emitted together with `prompt-preset/selected`, which carries only the first template.
 * @mode emit
 * @param sessionId - the session whose prompt override changed.
 * @param active - the template ids it runs from the next step, in order.
 */
'prompt-preset/active'(sessionId: SessionId, active: readonly string[]): void
```

Types: [SessionId](core.md)

Source: [`packages/preset/prompt-presets/src/types.ts`](../../packages/preset/prompt-presets/src/types.ts)

<a id="prompt-presetchanged--emit"></a>

#### `prompt-preset/changed` — emit

The stored roster changed: a preset was created, edited, deleted, or the default moved. Payload-free because every consumer re-reads the roster.

```ts cordis-catalog
/**
 * The stored roster changed: a preset was created, edited, deleted, or the
 * default moved. Payload-free because every consumer re-reads the roster.
 * @mode emit
 */
'prompt-preset/changed'(): void
```

Source: [`packages/preset/prompt-presets/src/types.ts`](../../packages/preset/prompt-presets/src/types.ts)

<a id="prompt-presetselected--emit"></a>

#### `prompt-preset/selected` — emit

One session committed a prompt-template selection to its durable log. Consumers invalidate only state derived from that session's prompt.

```ts cordis-catalog
/**
 * One session committed a prompt-template selection to its durable log.
 * Consumers invalidate only state derived from that session's prompt.
 * @mode emit
 * @param sessionId - the session whose prompt override changed.
 * @param promptPreset - the first template of the committed selection, or null.
 */
'prompt-preset/selected'(sessionId: SessionId, promptPreset: string | null): void
```

Types: [SessionId](core.md)

Source: [`packages/preset/prompt-presets/src/types.ts`](../../packages/preset/prompt-presets/src/types.ts)

<a id="scenario-kit-events"></a>

### `scenario-kit/*` events

<a id="scenario-kitapplied--emit"></a>

#### `scenario-kit/applied` — emit

One Session recorded a kit, or cleared it with `null`.

```ts cordis-catalog
/**
 * One Session recorded a kit, or cleared it with `null`.
 * @mode emit
 * @param sessionId - the Session whose kit changed.
 * @param kit - the recorded kit id, or null.
 */
'scenario-kit/applied'(sessionId: SessionId, kit: string | null): void
```

Types: [SessionId](core.md)

Source: [`packages/preset/scenario-kits/src/types.ts`](../../packages/preset/scenario-kits/src/types.ts)

<a id="scenario-kitchanged--emit"></a>

#### `scenario-kit/changed` — emit

The stored kits or a project default changed. Payload-free because every consumer re-reads the roster.

```ts cordis-catalog
/**
 * The stored kits or a project default changed. Payload-free because every consumer re-reads the roster.
 * @mode emit
 */
'scenario-kit/changed'(): void
```

Source: [`packages/preset/scenario-kits/src/types.ts`](../../packages/preset/scenario-kits/src/types.ts)

<a id="session-defaults-events"></a>

### `session-defaults/*` events

<a id="session-defaultschanged--emit"></a>

#### `session-defaults/changed` — emit

SessionDefaultsView 中除 `revision` 以外的内容变了，或者预览用到的模型、权限、提示词预设、技能或 MCP 服务器的开关变了，使用者重新读取。

```ts cordis-catalog
/**
 * {@link SessionDefaultsView} 中除 `revision` 以外的内容变了，或者预览用到的模型、权限、提示词预设、技能或 MCP 服务器的开关变了，使用者重新读取。
 * @mode emit
 */
'session-defaults/changed'(): void
```

Source: [`packages/preset/session-defaults/src/types.ts`](../../packages/preset/session-defaults/src/types.ts)
<!-- END GENERATED cordis-surface -->
