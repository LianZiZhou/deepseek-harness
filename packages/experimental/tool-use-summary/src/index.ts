/**
 * Asynchronous per-batch tool-use summary plugin (#15).
 *
 * Hooks `tools/post-batch` non-blockingly so tool batches never stall the next
 * model step, summarizes the batch into a short UI label (via heuristic or
 * optional lightweight helper LLM), persists a durable `plugin:tool-use-summary/batch`
 * record on the Session, and exposes a live SessionProjection.
 *
 * @module @deepseek-ai/dsh-tool-use-summary
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { BlockAssembler, type GenerateOptions, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { PostToolBatchContext, PostToolBatchEntry } from '@deepseek-ai/dsh-tools'

/** Durable plugin-record key persisted in the Session log. */
const TOOL_USE_SUMMARY_RECORD = 'plugin:tool-use-summary/batch' as const

/** Durable summary record written for one settled tool batch. */
export interface ToolUseSummaryRecord {
  readonly turn: number
  readonly step: number
  readonly summary: string
  readonly callIds: readonly ToolCallId[]
  readonly toolNames: readonly string[]
  readonly errorCount: number
  readonly source: 'heuristic' | 'llm'
  readonly createdAt: number
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'tool-use-summary': true
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Durable one-line summary persisted for one settled batch of tool calls. */
    'plugin:tool-use-summary/batch': ToolUseSummaryRecord
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    toolUseSummaries: readonly ToolUseSummaryRecord[]
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolUseSummary: ToolUseSummaryService
  }
  interface Events {
    /**
     * Emitted after a tool batch summary is generated and persisted.
     * @param payload.sessionId - the Session that ran the tool batch.
     * @param payload.record - the persisted summary record.
     * @mode emit
     */
    'tool-use-summary/ready'(payload: { sessionId: SessionId; record: ToolUseSummaryRecord }): void
  }
}

/** Configuration for {@link ToolUseSummaryService}. */
export interface ToolUseSummaryConfig {
  /** Use an async helper LLM call to synthesize natural-language batch labels. Defaults to `false` (heuristic). */
  useLlm?: boolean
  /** Optional explicit provider for helper summarization; defaults to session route. */
  provider?: string
  /** Optional explicit model for helper summarization; defaults to session route. */
  model?: string
  /** Maximum output tokens for the helper summary call. Defaults to `60`. */
  maxTokens?: number
  /** Maximum characters kept for the one-line summary label. Defaults to `96`. */
  maxSummaryChars?: number
}

const TOOL_USE_SUMMARY_SYSTEM = [
  'Summarize the completed batch of tool calls in one concise past-tense UI label (<= 10 words).',
  'Focus on the key files, commands, or actions performed. Return plain text only with no quotes or markdown.',
].join('\n')

const toolCallIdSchema = zod.string().min(1).transform(value => brandString<ToolCallId>(value))
const toolUseSummaryRecordSchema: zod.ZodType<ToolUseSummaryRecord> = zod.object({
  turn: zod.number(),
  step: zod.number(),
  summary: zod.string(),
  callIds: zod.array(toolCallIdSchema),
  toolNames: zod.array(zod.string()),
  errorCount: zod.number(),
  source: zod.enum(['heuristic', 'llm']),
  createdAt: zod.number(),
}).strict()

const toolUseSummariesSchema = zod.array(toolUseSummaryRecordSchema)

/** Session projection collecting all persisted tool-use batch summaries in order. */
const toolUseSummaryProjectionDefinition = {
  key: 'toolUseSummaries',
  stateVersion: 1,
  stateSchema: toolUseSummariesSchema,
  init: (): ToolUseSummaryRecord[] => [],
  apply: (state: ToolUseSummaryRecord[], event: SessionEvent): ToolUseSummaryRecord[] => {
    const record = pluginRecordOf(event)
    if (record?.type !== TOOL_USE_SUMMARY_RECORD) return state
    const parsed = toolUseSummaryRecordSchema.safeParse(record.data)
    if (!parsed.success) return state
    return [...state, parsed.data]
  },
  wire: {
    viewSchema: toolUseSummariesSchema,
    view: (state: ToolUseSummaryRecord[]): ToolUseSummaryRecord[] => state,
  },
} satisfies ProjectionDefinition<'toolUseSummaries', ToolUseSummaryRecord[]>

/** Produce a compact deterministic one-line label for a batch of tool calls. */
function buildHeuristicToolUseSummary(
  entries: readonly PostToolBatchEntry[],
  maxChars = 96,
): string {
  if (entries.length === 0) return ''
  const counts = new Map<string, number>()
  let errors = 0
  for (const entry of entries) {
    counts.set(entry.exec.name, (counts.get(entry.exec.name) ?? 0) + 1)
    if (entry.result.isError) errors += 1
  }
  const parts: string[] = []
  for (const [name, count] of counts) {
    parts.push(count === 1 ? name : `${name} x${count}`)
  }
  const base = entries.length === 1
    ? `Ran ${parts[0]}`
    : `Ran ${entries.length} tools (${parts.join(', ')})`
  const full = errors > 0 ? `${base} [${errors} failed]` : base
  return full.length <= maxChars ? full : `${full.slice(0, Math.max(1, maxChars - 1))}…`
}

function sanitizeSummaryLine(raw: string, maxChars: number): string {
  const firstLine = raw.trim().split(/\r?\n/, 1)[0]?.trim() ?? ''
  const unquoted = firstLine.replace(/^["'`]+|["'`]+$/g, '').trim()
  if (unquoted.length <= maxChars) return unquoted
  return `${unquoted.slice(0, Math.max(1, maxChars - 1))}…`
}

function formatBatchForPrompt(entries: readonly PostToolBatchEntry[]): string {
  return entries.map((entry, idx) => {
    const args = JSON.stringify(entry.exec.arguments)
    const clippedArgs = args.length > 160 ? `${args.slice(0, 159)}…` : args
    const status = entry.result.isError ? 'error' : 'ok'
    return `${idx + 1}. ${entry.exec.name}(${clippedArgs}) -> ${status}`
  }).join('\n')
}

/** Non-blocking per-batch tool-use summary service. */
export class ToolUseSummaryService extends Service {
  static inject = ['sessionProjections']
  /** 会话投影用于识别每批工具调用摘要的插件记录类型。 */
  static readonly RECORD_TYPE = TOOL_USE_SUMMARY_RECORD

  static Config: z<ToolUseSummaryConfig> = z.object({
    useLlm: z.boolean().default(false),
    provider: z.string(),
    model: z.string(),
    maxTokens: z.number().step(1).min(8).max(256).default(60),
    maxSummaryChars: z.number().step(1).min(16).max(240).default(96),
  })

  private readonly config: Required<Pick<ToolUseSummaryConfig, 'useLlm' | 'maxTokens' | 'maxSummaryChars'>> & {
    readonly provider?: string
    readonly model?: string
  }
  private readonly inFlight = new Set<Promise<void>>()
  private readonly controllers = new WeakMap<Session, Set<AbortController>>()
  private readonly allControllers = new Set<AbortController>()
  private readonly projection: Promise<ProjectionHandle<ToolUseSummaryRecord[]>>

  constructor(ctx: Context, config: ToolUseSummaryConfig = {}) {
    super(ctx, 'toolUseSummary')
    this.config = {
      useLlm: config.useLlm ?? false,
      maxTokens: config.maxTokens ?? 60,
      maxSummaryChars: config.maxSummaryChars ?? 96,
      ...config.provider !== undefined ? { provider: config.provider } : {},
      ...config.model !== undefined ? { model: config.model } : {},
    }
    this.projection = ctx.sessionProjections.register(toolUseSummaryProjectionDefinition)

    ctx.effect(() => {
      const stopPostBatch = ctx.on('tools/post-batch', async (batch, next) => {
        if (batch.agent !== undefined && batch.entries.length > 0 && !batch.signal.aborted) {
          this.scheduleBatchSummary(batch)
        }
        return next()
      })
      const stopDisposed = ctx.on('agent/disposed', ({ agent }) => {
        this.abortSession(agent.session)
      })
      return () => {
        stopPostBatch()
        stopDisposed()
        this.abortAll()
      }
    }, 'tool-use-summary listeners')
  }

  protected async [Service.init](): Promise<void> {
    await this.projection
  }

  /**
   * Read all persisted tool-use batch summaries for a Session.
   * @param session - the Session to read.
   * @returns the summaries in log order.
   */
  async list(session: Session): Promise<readonly ToolUseSummaryRecord[]> {
    return (await this.projection).stateOf(session)
  }

  /** Await all currently in-flight background summary tasks (useful for tests/shutdown). */
  async drain(): Promise<void> {
    await Promise.allSettled([...this.inFlight])
  }

  private scheduleBatchSummary(batch: PostToolBatchContext): void {
    const agent = batch.agent
    if (agent === undefined) return
    const session = agent.session
    const controller = new AbortController()
    this.allControllers.add(controller)
    let bucket = this.controllers.get(session)
    if (bucket === undefined) {
      bucket = new Set()
      this.controllers.set(session, bucket)
    }
    bucket.add(controller)

    const task = (async () => {
      try {
        const record = await this.buildRecord(batch, controller.signal)
        if (controller.signal.aborted || record === null) return
        appendPluginRecord(session, TOOL_USE_SUMMARY_RECORD, record)
        this.ctx.emit('tool-use-summary/ready', { sessionId: session.id, record })
      } catch (error: unknown) {
        this.ctx.logger.debug('tool-use-summary skipped batch due to error: %s', String(error))
      } finally {
        this.allControllers.delete(controller)
        bucket.delete(controller)
      }
    })()

    this.inFlight.add(task)
    void task.finally(() => {
      this.inFlight.delete(task)
    })
  }

  private async buildRecord(
    batch: PostToolBatchContext,
    signal: AbortSignal,
  ): Promise<ToolUseSummaryRecord | null> {
    const { entries, agent } = batch
    if (entries.length === 0 || agent === undefined) return null

    const callIds = entries.map(e => e.exec.callId)
    const toolNames = entries.map(e => e.exec.name)
    const errorCount = entries.filter(e => e.result.isError).length
    const heuristic = buildHeuristicToolUseSummary(entries, this.config.maxSummaryChars)

    let summary = heuristic
    let source: 'heuristic' | 'llm' = 'heuristic'

    if (this.config.useLlm) {
      const llmSummary = await this.tryLlmSummary(batch, signal)
      if (llmSummary !== null && llmSummary.length > 0) {
        summary = llmSummary
        source = 'llm'
      }
    }

    return {
      turn: batch.turn ?? 0,
      step: batch.step ?? 0,
      summary,
      callIds,
      toolNames,
      errorCount,
      source,
      createdAt: Date.now(),
    }
  }

  private async tryLlmSummary(
    batch: PostToolBatchContext,
    signal: AbortSignal,
  ): Promise<string | null> {
    const llm = this.ctx.get('llm')
    const agent = batch.agent
    if (llm === undefined || agent === undefined) return null
    const headerRoute = agent.session.requestHeader()?.config
    const provider = this.config.provider ?? headerRoute?.provider ?? agent.options.provider
    const model = this.config.model ?? headerRoute?.model ?? agent.options.model
    if (!provider || !model) return null

    const options: GenerateOptions = {
      provider,
      model,
      system: TOOL_USE_SUMMARY_SYSTEM,
      messages: [
        { role: 'user', content: [{ type: 'text', text: formatBatchForPrompt(batch.entries) }] },
      ],
      maxTokens: this.config.maxTokens,
      temperature: 0,
      sessionId: agent.session.id,
      purpose: 'tool-use-summary',
      signal,
    }
    try {
      const assembler = new BlockAssembler()
      for await (const chunk of llm.stream(options)) {
        if (signal.aborted) return null
        assembler.push(chunk)
      }
      if (assembler.finish.kind !== 'stop' && assembler.finish.kind !== 'max-tokens') return null
      const text = assembler.blocks()
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map(b => b.text)
        .join(' ')
      const clean = sanitizeSummaryLine(text, this.config.maxSummaryChars)
      return clean.length > 0 ? clean : null
    } catch {
      return null
    }
  }

  private abortSession(session: Session): void {
    const bucket = this.controllers.get(session)
    if (bucket === undefined) return
    this.controllers.delete(session)
    for (const c of bucket) {
      c.abort(new Error('tool-use-summary session disposed'))
      this.allControllers.delete(c)
    }
  }

  private abortAll(): void {
    for (const c of [...this.allControllers]) {
      c.abort(new Error('tool-use-summary service disposed'))
    }
    this.allControllers.clear()
  }
}

export default ToolUseSummaryService
