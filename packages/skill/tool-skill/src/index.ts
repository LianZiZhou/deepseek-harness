/**
 * Durable session skill catalog and model-facing `skill` loader tool.
 *
 * @module @deepseek-ai/dsh-tool-skill
 */

import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-exec-host-policy'
import type {} from '@deepseek-ai/dsh-capability-library'
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { createUserMessage, LlmError } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent, type UserMessage } from '@deepseek-ai/dsh-session'
import {
  isModelInvocable,
  isSkillName,
  isUserInvocable,
  renderSkillContent,
  SkillError,
  type SkillInvocationSource,
  type SkillResourceBase,
  type SkillSummary,
  type SkillViewOptions,
} from '@deepseek-ai/dsh-skill'
import {
  catalogBudget,
  catalogChanges,
  fitsDescribed,
  omittedChangeDescriptions,
  omittedDescriptions,
  renderCatalogLines,
  renderChangeLines,
  type CatalogChanges,
} from './budget.ts'

export type { CatalogChanges } from './budget.ts'

export const name = 'tool-skill'
export const inject = ['agents', 'tools', 'skills', 'workingDirectory']

const DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH = 500
const DEFAULT_CATALOG_BUDGET_RATIO = 0.02
const DEFAULT_CATALOG_BUDGET_MAX_TOKENS = 5000
const DEFAULT_USAGE_WINDOW_DAYS = 30
const DAY_MS = 86_400_000
/**
 * Durable provider and item records for one published session skill catalog. The catalog is a
 * `catalog`-form context, so it records the entries it published beside the
 * model-facing prose: a consumer presenting the list must not re-parse the
 * `<available_skills>` block, whose framing exists for the model.
 */
export interface SkillCatalogSource {
  readonly kind: 'skill-catalog'
  readonly form: 'catalog'
  /** Marks a replacement catalog or change notice rather than this session's first publication. */
  readonly update?: true
  /** Some discovery failed; entries contain only skills found in this observation. Absence means complete. */
  readonly incomplete?: true
  /**
   * The complete catalog the model holds after this message, in catalog order, each with its capped description.
   * A full catalog lists exactly these names; a change notice (`changes` present) applies its changes to the
   * preceding catalog to reach this list.
   */
  readonly entries: readonly { readonly name: string; readonly description: string }[]
  /** Names the message lists without their description to fit the catalog budget. Absence means none. */
  readonly omitted?: readonly string[]
  /** Marks a change notice and names what changed since the preceding catalog. Absence marks a full catalog. */
  readonly changes?: CatalogChanges
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'skill-catalog': SkillCatalogSource
  }
}

/**
 * One lookup's options, with the host-switch decision its filter and rendering both use.
 * @property switchable - whether the agent's model can run tool calls on more than one machine.
 */
interface SkillLookup extends SkillViewOptions {
  readonly switchable: boolean
}

/** Durable entry list mirroring the rendered catalog lines, for non-model consumers. */
function catalogSourceEntries(
  skills: SkillSummary[],
  descriptionMaxLength: number,
): SkillCatalogSource['entries'] {
  return skills.map(skill => ({
    name: skill.name,
    description: catalogDescription(skill.description, descriptionMaxLength),
  }))
}

/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
  /**
   * Exact skill names omitted from this tool's catalog, named loads and user invocations, in addition to the skills
   * the capability library excludes from a Session's set.
   */
  excludedSkills?: string[]
  /**
   * Share of the step model's context window that the descriptions of one full catalog or change notice may use,
   * greater than 0 and at most 1. Every name is listed whatever the budget.
   */
  catalogBudgetRatio?: number
  /** Ceiling, in estimated tokens, of the description budget; also the budget when the model reports no window. */
  catalogBudgetMaxTokens?: number
  /** Days of recorded `skill` calls that rank which descriptions a budgeted catalog keeps. */
  usageWindowDays?: number
}

/** Validate and default the model-facing skill catalog configuration. */
export const Config: z<Config> = z.object({
  catalogDescriptionMaxLength: z.number().default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH),
  excludedSkills: z.array(z.string()).default([]),
  catalogBudgetRatio: z.number().default(DEFAULT_CATALOG_BUDGET_RATIO),
  catalogBudgetMaxTokens: z.number().default(DEFAULT_CATALOG_BUDGET_MAX_TOKENS),
  usageWindowDays: z.number().default(DEFAULT_USAGE_WINDOW_DAYS),
})

/**
 * Register the model-facing skill loader and its visibility-matched
 * durable session catalog. The catalog is emitted only when the calling agent
 * resolves this plugin's exact tool registration; a restriction or scoped
 * same-name shadow therefore removes both the schema and its call guidance.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const catalogDescriptionMaxLength = config.catalogDescriptionMaxLength ?? DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH
  assertPositiveInteger('catalogDescriptionMaxLength', catalogDescriptionMaxLength, 3)
  const catalogBudgetRatio = config.catalogBudgetRatio ?? DEFAULT_CATALOG_BUDGET_RATIO
  if (!Number.isFinite(catalogBudgetRatio) || catalogBudgetRatio <= 0 || catalogBudgetRatio > 1) {
    throw new Error('tool-skill: catalogBudgetRatio must be greater than 0 and at most 1')
  }
  const catalogBudgetMaxTokens = config.catalogBudgetMaxTokens ?? DEFAULT_CATALOG_BUDGET_MAX_TOKENS
  assertPositiveInteger('catalogBudgetMaxTokens', catalogBudgetMaxTokens)
  const usageWindowDays = config.usageWindowDays ?? DEFAULT_USAGE_WINDOW_DAYS
  assertPositiveInteger('usageWindowDays', usageWindowDays)

  const excludedSkills = new Set(config.excludedSkills)
  for (const name of excludedSkills) {
    if (!isSkillName(name)) throw new RangeError(`invalid excluded skill name "${name}"`)
  }

  // A skill is offered when the deployment does not exclude it and, while the capability library is mounted, the
  // Session's capability set includes it. The set is read per use, so a set the library changes for the Session is
  // seen at the next step, and the catalog digest then appends a replacement.
  const offeredFor = async (agent: Agent | undefined): Promise<(name: string) => boolean> => {
    const library = ctx.get('capabilityLibrary')
    if (agent === undefined || library === undefined) return name => !excludedSkills.has(name)
    const effective = await library.effective(agent.session)
    return name => !excludedSkills.has(name) && effective.enabled({ kind: 'skill', name })
  }

  // Project skills come from the checkout the agent's tool calls target. The agent is its own scope
  // key, so the lookup resolves the layered registry exactly as this agent's composition sees it. The
  // host-switch decision is taken once, so a list recorded while the lookup awaits changes neither the filter
  // nor the rendered directory of its results.
  const lookupFor = async (agent: Agent, signal: AbortSignal): Promise<SkillLookup> => {
    const canSwitch = ctx.get('execHostPolicy')?.canSwitchHosts(agent.session)
    // Without the service nothing reports a switch, so no host is treated as the agent's only machine.
    const switchable = canSwitch === true
    const hostIsOnlyMachine = canSwitch === false
    const host = ctx.workingDirectory.host(agent.session)
    if (host === undefined) return { cwd: await ctx.workingDirectory.ensure(agent, signal), switchable, signal, scope: agent }
    return { cwd: host.cwd, host: host.id, hostIsOnlyMachine, switchable, signal, scope: agent }
  }

  // On an agent's only machine, a skill qualifies when its resources are in a directory on that host or at a URL,
  // or when it has no resource base.
  const usable = (lookup: SkillViewOptions, skill: SkillSummary): boolean => {
    if (lookup.host === undefined || lookup.hostIsOnlyMachine !== true) return true
    const base = skill.resourceBase
    return base === undefined || base.kind === 'url' || (base.kind === 'directory' && base.host === lookup.host)
  }

  // A base directory names its host only while the agent's model can switch hosts; one without a host is on this machine.
  const located = (base: SkillResourceBase | undefined, lookup: SkillLookup): { resourceBase?: SkillResourceBase } => {
    if (base === undefined) return {}
    if (base.kind !== 'directory') return { resourceBase: { ...base } }
    const execHostPolicy = ctx.get('execHostPolicy')
    if (!lookup.switchable || execHostPolicy === undefined) return { resourceBase: { kind: 'directory', path: base.path } }
    return { resourceBase: { kind: 'directory', path: base.path, host: base.host ?? execHostPolicy.localAlias } }
  }

  const skillTool = defineTool({
    name: 'skill',
    host: 'independent',
    description: 'Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.',
    parameters: {
      name: { type: 'string', required: true, description: 'The exact skill name from the available skills list.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          provider: { type: 'string', required: true },
          resourceBase: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'directory' },
                  path: { type: 'string', required: true },
                  host: { type: 'string' },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'url' },
                  url: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'opaque' },
                  description: { type: 'string', required: true },
                },
              },
            ],
          },
          content: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSkillContent(value) }],
    },
    async execute(args, exec) {
      if (!isSkillName(args.name)) {
        throw new ToolArgsError([`invalid skill name "${args.name}"`])
      }
      const lookup = exec.agent === undefined ? { signal: exec.signal, switchable: false } : await lookupFor(exec.agent, exec.signal)
      const offered = await offeredFor(exec.agent)
      const summary = (await ctx.skills.list(lookup)).find(skill => skill.name === args.name && usable(lookup, skill))
      if (!summary || !offered(args.name)) {
        throw new SkillError(`skill "${args.name}" is unknown or no longer available`, 'SKILL_NOT_FOUND')
      }
      if (!isModelInvocable(summary)) {
        throw new SkillError(`skill "${args.name}" is not available for model invocation`, 'SKILL_NOT_MODEL_INVOCABLE')
      }
      const skill = await ctx.skills.get(args.name, lookup)
      if (!skill || !usable(lookup, skill)) {
        throw new SkillError(`skill "${args.name}" is unknown or no longer available`, 'SKILL_NOT_FOUND')
      }
      if (!isModelInvocable(skill)) {
        throw new SkillError(`skill "${args.name}" is not available for model invocation`, 'SKILL_NOT_MODEL_INVOCABLE')
      }
      return {
        name: skill.name,
        provider: skill.provider,
        ...located(skill.resourceBase, lookup),
        content: skill.content,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: `Load skill ${args.name}`, kind: 'read', rawInput: args.name }
    },
  })
  ctx.tools.register(skillTool)

  // User-explicit skill invocation: a claimed user message whose first line
  // starts with `/<name>` naming a user-invocable skill is a deterministic
  // load gesture. The rendered body enters this step as injected
  // instructions context appended after every other injection — background
  // first (workspace rules, runtime policy, the catalog), the material the
  // model must act on last, closest to its answer. Registration order makes
  // that placement deterministic: this listener registers before the catalog
  // listener, so the waterfall hands it the catalog-bearing list to extend.
  // Only `source.kind === 'user'` messages are scanned — external text
  // cannot forge the gesture — and a token naming no user-invocable skill
  // stays ordinary prose (the command registry is a different closed
  // namespace, resolved client-side before a line ever becomes a prompt).
  // This is the only entry point for `disable-model-invocation` skills; the
  // catalog and the `skill` tool below never see them.
  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const candidates = invokedSkillNames(messages)
    if (candidates.length === 0) return decision
    const offered = await offeredFor(agent)
    const names = candidates.filter(offered)
    if (names.length === 0) return decision
    signal.throwIfAborted()
    const lookup = await lookupFor(agent, signal)
    const injections: UserMessage[] = []
    for (const name of names) {
      const skill = await ctx.skills.get(name, lookup)
      signal.throwIfAborted()
      // Unknown names and user-disabled skills stay plain prose: the
      // gesture was never a claim this boundary recognizes. The check sits
      // on the loaded definition — the single lookup that produces what is
      // actually injected.
      if (skill === undefined || !isUserInvocable(skill) || !usable(lookup, skill)) continue
      const source: SkillInvocationSource = { kind: 'skill-invocation', name, form: 'instructions' }
      injections.push(createUserMessage({
        content: [{ type: 'text', text: renderSkillContent({ ...skill, ...located(skill.resourceBase, lookup) }) }],
        source,
      }))
    }
    if (injections.length === 0) return decision
    return { ...decision, messages: [...decision.messages, ...injections] }
  })

  // Register after the tool so reverse teardown removes guidance first. The listener shares the
  // tool's registration scope: every Agent under it receives the catalog, including one whose
  // scope restricts or shadows the tool.
  ctx.on('agent/pre-step', async (
    { agent, signal, modelSelection },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    signal.throwIfAborted()
    const lookup = await lookupFor(agent, signal)
    const offered = await offeredFor(agent)
    const snapshot = await ctx.skills.snapshot(lookup)
    signal.throwIfAborted()
    const skills = snapshot.skills.filter(skill => isModelInvocable(skill) && offered(skill.name) && usable(lookup, skill))
    const entries = catalogSourceEntries(skills, catalogDescriptionMaxLength)
    const incomplete = !snapshot.complete
    const digest = digestCatalogEntries(entries, incomplete)
    const history = catalogHistory(agent)
    const existing = catalogMessage(decision.messages)
    const withoutExisting = (): PreStepDecision => existing === undefined
      ? decision
      : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    if (history.held?.digest === digest) return withoutExisting()
    if (existing !== undefined && digestCatalogEntries(existing.entries, existing.incomplete) === digest) return decision
    if (!history.published && skills.length === 0 && !incomplete) return withoutExisting()

    const budget = catalogBudget(await contextWindowOf(modelSelection, signal), catalogBudgetRatio, catalogBudgetMaxTokens)
    const held = history.held
    let catalog: UserMessage
    if (held !== undefined && !held.incomplete && !incomplete) {
      const changes = catalogChanges(held.entries, entries)
      // A reordering alone changes the digest but not what the model can load.
      if (changes.added.length + changes.removed.length + changes.changed.length === 0) return withoutExisting()
      const mentioned = new Set([...changes.added, ...changes.changed])
      const fits = fitsDescribed(entries.filter(entry => mentioned.has(entry.name)), budget)
      const omitted = omittedChangeDescriptions(changes, entries, budget, fits ? new Map() : await usageOf(agent))
      catalog = renderCatalogChanges(changes, entries, omitted)
    } else {
      const fits = fitsDescribed(entries, budget)
      const omitted = omittedDescriptions(entries, budget, fits ? new Map() : await usageOf(agent))
      catalog = history.published
        ? renderCatalogUpdate(entries, incomplete, omitted)
        : renderCatalogMessage(entries, incomplete, omitted)
    }
    signal.throwIfAborted()
    return {
      ...decision,
      messages: existing === undefined
        ? [...decision.messages, catalog]
        : decision.messages.map(message => message.id === existing.message.id ? catalog : message),
    }
  })

  // The window of the step's model route; without the LLM service, a resolvable route, or a reported window the budget is its ceiling.
  const contextWindowOf = async (
    selection: Readonly<{ provider: string; model: string }>,
    signal: AbortSignal,
  ): Promise<number | undefined> => {
    const llm = ctx.get('llm')
    if (llm === undefined) return undefined
    try {
      return (await llm.resolveModelInfo(selection.provider, selection.model, signal)).context?.contextWindow
    } catch (error: unknown) {
      // The step's model request resolves the same route and reports this failure; the catalog must not preempt it.
      if (error instanceof LlmError) return undefined
      throw error
    }
  }

  // Recorded `skill` uses over the usage window: the capability library's host-wide counts while it is mounted,
  // otherwise this Session's own `skill` calls and `/name` invocations. Read only when a list exceeds its budget.
  const usageOf = async (agent: Agent): Promise<ReadonlyMap<string, number>> => {
    const library = ctx.get('capabilityLibrary')
    if (library !== undefined) {
      let counts: ReturnType<typeof library.callCounts>
      try {
        counts = library.callCounts({ days: usageWindowDays })
      } catch (error: unknown) {
        throw new Error(
          `tool-skill: usageWindowDays (${String(usageWindowDays)}) must not exceed the capability library's usageRetentionDays`,
          { cause: error },
        )
      }
      return new Map(counts.filter(count => count.kind === 'skill').map(count => [count.name, count.calls]))
    }
    return sessionSkillUses(await agent.session.readEvents(), Date.now() - usageWindowDays * DAY_MS)
  }
}

function renderCatalogMessage(entries: SkillCatalogSource['entries'], incomplete: boolean, omitted: readonly string[]): UserMessage {
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        entries.length === 0
          ? 'No skills could be confirmed in this discovery attempt.'
          : 'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
        '',
        '<available_skills>',
        ...renderCatalogLines(entries, new Set(omitted)),
        '</available_skills>',
        '',
        ...incomplete ? [incompleteCatalogNotice(), ''] : [],
        entries.length === 0
          ? 'Wait for an updated catalog before calling the `skill` tool. Do not infer skill instructions from an empty catalog.'
          : "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
        'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      entries,
      ...omitted.length === 0 ? {} : { omitted },
      ...incomplete ? { incomplete: true } : {},
    },
  })
}

function renderCatalogUpdate(entries: SkillCatalogSource['entries'], incomplete: boolean, omitted: readonly string[]): UserMessage {
  const availability = entries.length === 0
    ? [
      incomplete
        ? 'No skills could be confirmed in this discovery attempt. Do not use names from earlier skill catalogs.'
        : 'No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.',
      'A user may still invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool for it.',
    ]
    : [
      'Use only names in this replacement catalog. If the user names a listed skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting.',
      'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    ]
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        incomplete
          ? 'Skill discovery is incomplete. This catalog of currently available skills replaces every earlier available-skills list in this session:'
          : 'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:',
        '',
        '<available_skills>',
        ...renderCatalogLines(entries, new Set(omitted)),
        '</available_skills>',
        '',
        ...incomplete ? [incompleteCatalogNotice(), ''] : [],
        ...availability,
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      update: true,
      entries,
      ...omitted.length === 0 ? {} : { omitted },
      ...incomplete ? { incomplete: true } : {},
    },
  })
}

function incompleteCatalogNotice(): string {
  return 'Some skills could not be checked. Only confirmed skills are listed; a lower-priority definition of the same name may be selected when a preferred source is unavailable. Discovery will be retried on the next request.'
}

/**
 * A change notice: the differences from the catalog the model holds, with the resulting catalog recorded as `entries`.
 * The pseudo-XML escaping of descriptions belongs to the model-facing frame and is never stored.
 */
function renderCatalogChanges(changes: CatalogChanges, entries: SkillCatalogSource['entries'], omitted: readonly string[]): UserMessage {
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'The available skill catalog changed. Apply these changes to the latest available-skills list in this session:',
        '',
        '<skill_catalog_changes>',
        ...renderChangeLines(changes, entries, new Set(omitted)),
        '</skill_catalog_changes>',
        '',
        'Use only names that remain available. A skill listed without a description can still be loaded with the `skill` tool by its exact name. If the user names an available skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting.',
        'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      update: true,
      entries,
      ...omitted.length === 0 ? {} : { omitted },
      changes,
    },
  })
}

/**
 * Catalog identity includes durable entries and completeness so recovery clears
 * a discovery warning even when the entries are unchanged.
 */
function digestCatalogEntries(entries: SkillCatalogSource['entries'], incomplete = false): string {
  // JSON per entry rather than a separator character: every separator is itself
  // a legal description character, so only quoting makes the boundary exact.
  const canonical = entries.map(entry => JSON.stringify([entry.name, entry.description])).join('\n')
  return createHash('sha256')
    .update(incomplete ? 'incomplete\n' : '')
    .update(canonical)
    .digest('hex')
}

/**
 * Entries of one durable catalog message, or undefined when the record is not a
 * usable catalog.
 *
 * `agent.session.snapshotEvents()` may contain a resumed, forked, or externally written seed,
 * and seed validation only guarantees a source object with a non-empty `kind`;
 * no per-kind field is checked there. An unreadable record is therefore treated
 * as "not this plugin's catalog" — the posture the replaced content digest had —
 * rather than throwing inside the step listener, which would fail every
 * subsequent turn of that session.
 */
function readCatalogEntries(source: unknown): SkillCatalogSource['entries'] | undefined {
  const entries = (source as { entries?: unknown }).entries
  if (!Array.isArray(entries)) return undefined
  const readable: { name: string; description: string }[] = []
  for (const entry of entries as readonly unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const { name, description } = entry as { name?: unknown; description?: unknown }
    if (typeof name !== 'string' || name === '' || typeof description !== 'string') return undefined
    readable.push({ name, description })
  }
  return readable
}

/** The catalog the model holds: the newest visible catalog record, its entries, completeness, and digest. */
interface HeldCatalog {
  readonly entries: SkillCatalogSource['entries']
  readonly incomplete: boolean
  readonly digest: string
}

/**
 * The catalog the model holds and whether any catalog was ever published. The newest visible record supplies the
 * held entries only while a visible full catalog precedes it, so a change notice whose base catalog compaction
 * removed from the surface yields no held catalog and the next step publishes a full one.
 */
function catalogHistory(agent: Agent): { held?: HeldCatalog; published: boolean } {
  const visible = new Set(agent.session.surface.nodes)
  let published = false
  let held: HeldCatalog | undefined
  for (let index = agent.session.seq - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const event = agent.session.eventAt(SessionSeq(index))
    if (event === undefined) {
      throw new Error(`skill catalog cannot read seq ${String(index)} below the current Session length`)
    }
    if (event.type !== 'user/message' || event.data.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(event.data.source)
    if (entries === undefined) continue
    published = true
    if (!visible.has(event.seq)) continue
    const incomplete = event.data.source.incomplete === true
    held ??= { entries, incomplete, digest: digestCatalogEntries(entries, incomplete) }
    if (event.data.source.changes === undefined) return { held, published }
  }
  return { published }
}

/**
 * Uses of each skill in a Session's events since a time: `skill` tool calls naming it and `/name` invocations.
 * @param events - the Session's events.
 * @param since - epoch milliseconds of the oldest counted use.
 * @returns use counts by skill name.
 */
function sessionSkillUses(events: readonly SessionEvent[], since: number): Map<string, number> {
  const uses = new Map<string, number>()
  const count = (name: string): void => { uses.set(name, (uses.get(name) ?? 0) + 1) }
  for (const event of events) {
    if (event.time < since) continue
    if (event.type === 'tool/call' && event.data.name === 'skill') {
      const name = calledSkillName(event.data.arguments)
      if (name !== undefined) count(name)
    } else if (event.type === 'user/message' && event.data.source.kind === 'skill-invocation') {
      count(event.data.source.name)
    }
  }
  return uses
}

/** The skill a `skill` call's JSON arguments name, or undefined when they name none. */
function calledSkillName(json: string): string | undefined {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch (_malformed) {
    // Model-written arguments may be malformed; such a call loaded no skill.
    return undefined
  }
  if (typeof value !== 'object' || value === null || !('name' in value)) return undefined
  return typeof value.name === 'string' && isSkillName(value.name) ? value.name : undefined
}

function catalogMessage(
  messages: readonly UserMessage[],
): { message: UserMessage; entries: SkillCatalogSource['entries']; incomplete: boolean } | undefined {
  for (const message of messages) {
    if (message.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(message.source)
    if (entries !== undefined) return { message, entries, incomplete: message.source.incomplete === true }
  }
  return undefined
}

function catalogDescription(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= maxLength ? normalized : `${normalized.slice(0, maxLength - 3)}...`
}

function assertPositiveInteger(name: string, value: number, minimum = 1): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`tool-skill: ${name} must be an integer greater than or equal to ${minimum}`)
  }
}

/**
 * A whitespace-bounded `/name` token (the public skill-name grammar) anywhere
 * in the text — the same word-boundary shape the transcript chip decoration
 * uses, so a gesture reads as one wherever it sits in the sentence. A second
 * `/` or any non-boundary character breaks the match, which keeps file paths
 * (`/usr/bin`) and fractions (`5/8`) out.
 */
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

/**
 * `/name` gesture tokens from the claimed user messages, deduplicated in
 * first-seen order. Every text block of direct user input is scanned; no
 * other source can forge a gesture.
 * @param messages - the step's claimed batch.
 * @returns candidate skill names, unvalidated against the registry.
 */
function invokedSkillNames(messages: readonly UserMessage[]): string[] {
  const names: string[] = []
  for (const message of messages) {
    if ((message.source as { kind?: unknown }).kind !== 'user') continue
    for (const block of message.content) {
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(SKILL_GESTURE)) {
        const name = match[2]
        if (name !== undefined && !names.includes(name)) names.push(name)
      }
    }
  }
  return names
}
