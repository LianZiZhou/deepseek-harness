/**
 * Compaction preferences and live progress (`ctx.compactionControl`).
 * @module @deepseek-ai/dsh-compaction-control
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { CompactAt, CompactionBalance, CompactionControl, CompactionSummaryPreference } from '@deepseek-ai/dsh-compaction'
import type { SessionId } from '@deepseek-ai/dsh-session'
// Type-only: the optional settings service's Context merge.
import type {} from '@deepseek-ai/dsh-settings'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CompactionProgressFeed } from './feed.ts'
import { describeProviderModels } from './models.ts'
import { assertSettings, readBalance, readCompactAt, readSummaryPreference } from './settings.ts'
import type {
  CompactionDisplay, CompactionKeepRecent, CompactionKeepUserMessages, CompactionProgressFrame, CompactionProviderFacts, ProviderCompactAt,
} from './types.ts'

export type * from './types.ts'

/** Plugin configuration; the settings page and the provider pages edit every volatile field. */
export interface Config {
  /** Provider that writes summaries; `''` with `summaryModel` uses the conversation's own model. */
  summaryProvider: Volatile<string>
  /** Model that writes summaries; set together with `summaryProvider`. */
  summaryModel: Volatile<string>
  /** Reasoning effort of the summary model; `''` uses its default. */
  summaryEffort: Volatile<string>
  /** Repeat a failed summary on the conversation's own model. */
  summaryFallback: Volatile<boolean>
  /** Guidance that replaces the shipped summary prompt; `''` keeps the shipped one. */
  prompt: Volatile<string>
  /** Compact-at size for models without a more specific one; `''` keeps the shipped threshold. */
  compactAt: Volatile<string>
  /** Compact-at sizes by provider id. */
  providers: Volatile<Record<string, ProviderCompactAt>>
  /** Recent messages a checkpoint repeats word for word. */
  keepRecent: Volatile<CompactionKeepRecent>
  /** Earlier words of the user a checkpoint repeats. */
  keepUserMessages: Volatile<CompactionKeepUserMessages>
  /** Write the summary in the background before the conversation reaches its compact-at size, where the deployment enables it. */
  background: Volatile<boolean>
  /** Shorten old tool results first and summarize only when that frees too little. */
  trimToolResults: Volatile<boolean>
  /** How the conversation shows a running compaction. */
  display: Volatile<CompactionDisplay>
  /** Most characters of `prompt`; it is sent with every summary request. */
  maxPromptLength: number
  /** Longest time streamed summary text waits to be sent together with later text, in milliseconds. */
  progressFlushMs: number
}

/** Compaction preferences, their defaults, and the progress stream behind the `compactionControl` Remote namespace. */
export class CompactionControlService extends TypertRemoteService implements CompactionControl {
  static inject = ['llm', 'typert']

  static Config = z.object({
    summaryProvider: z.string().default('').volatile(),
    summaryModel: z.string().default('').volatile(),
    summaryEffort: z.string().default('').volatile(),
    summaryFallback: z.boolean().default(true).volatile(),
    prompt: z.string().default('').volatile(),
    compactAt: z.string().default('').volatile(),
    providers: z.dict(z.object({ compactAt: z.string(), models: z.dict(z.string()) })).default({}).volatile(),
    keepRecent: z.union([z.const('none'), z.const('less'), z.const('standard')]).default('standard').volatile(),
    keepUserMessages: z.union([z.const('less'), z.const('standard'), z.const('more')]).default('standard').volatile(),
    background: z.boolean().default(true).volatile(),
    trimToolResults: z.boolean().default(true).volatile(),
    display: z.union([
      z.const('stream'), z.const('meter'), z.const('bar'), z.const('steps'), z.const('outline'), z.const('fold'), z.const('line'),
    ]).default('stream').volatile(),
    maxPromptLength: z.natural().min(1).default(20_000),
    progressFlushMs: z.natural().default(80),
  })

  private readonly feed: CompactionProgressFeed

  /**
   * @param ctx - Host context.
   * @param config - resolved entry config.
   * @throws {Error} when a stored setting has a value this service cannot apply.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'compactionControl')
    assertSettings(config, config.maxPromptLength)
    // Outermost, so the candidate arrives parsed; a refused edit leaves the stored settings unchanged.
    ctx.on('internal/config', (fiber, next) => {
      const candidate = next() as Config
      if (fiber === ctx.fiber) assertSettings(candidate, candidate.maxPromptLength)
      return candidate
    }, { prepend: true })
    // The settings page renders its own form, so the generic page must not also generate a raw one.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })

    this.feed = new CompactionProgressFeed(config.progressFlushMs)
    ctx.effect(() => () => { this.feed.close() }, 'compaction-control: progress streams')
    // A backend emits from the isolated realm of its preset.
    ctx.on('compaction/progress', ({ session, update }) => { this.feed.accept(session, update) }, { global: true })
    ctx.on('session/disposed', (session) => { this.feed.forget(session) }, { global: true })
  }

  summary(): CompactionSummaryPreference {
    return readSummaryPreference(this.config)
  }

  compactAt(target: { readonly provider: string; readonly model: string }): CompactAt | undefined {
    return readCompactAt(this.config, target)
  }

  balance(): CompactionBalance {
    return readBalance(this.config)
  }

  /**
   * Follow the compactions of one Session. The stream stays open between compactions, and frames
   * that a slow consumer missed arrive as one.
   *
   * The Gateway names this call's Session resource from `sessionId` through the session controller's
   * resolver. The call does not load the Session.
   * @param sessionId - Session to follow.
   * @param signal - Remote generation lifetime.
   * @returns the current state, then every change, until cancellation.
   */
  @Remote({ mode: 'stream' })
  follow(sessionId: SessionId, signal: AbortSignal): AsyncIterable<CompactionProgressFrame> {
    return this.feed.follow(sessionId, signal)
  }

  /**
   * Describe the sizes at which each model of one provider can compact. A model that its adapter
   * cannot resolve is left out.
   * @param provider - provider route id, as requests and the provider directory name it.
   * @returns the provider's listed models with their windows and thresholds; none while no adapter serves the provider.
   * @throws RemoteError when the provider's models cannot be listed.
   */
  @Remote
  describeProvider(provider: string): Promise<CompactionProviderFacts> {
    return describeProviderModels(this.ctx, provider)
  }
}

export default CompactionControlService
