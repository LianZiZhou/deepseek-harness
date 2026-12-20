/**
 * Experimental context-mode for DeepSeek Harness. The published `context-mode` package runs unmodified in a Worker
 * through its OpenCode 2 plugin entry, one instance per Session and working directory: large `bash`, `pwsh`, `read`,
 * `grep`, and `web_fetch` results are stored and replaced by a search pointer, the model receives the `ctx_*` tools,
 * and upstream's instructions join the system prompt. `ctx_execute` and `ctx_batch` run outside the DSH sandbox, so
 * they need approval while a Session's sandbox confines commands.
 * @see [Use this package](../README.md#use-this-package)
 * @module @deepseek-ai/dsh-context-mode
 */
import type {} from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'

import { isAbsolute, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { Session } from '@deepseek-ai/dsh-session'
import type { PostToolDecision, PreToolDecision, ToolDefinition, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ContextModeEngine } from './engine.ts'
import { EXECUTION_TOOLS, GATED_TOOLS, INTERCEPTED_TOOLS, isIntercepted, sourceLabel, upstreamCall } from './mapping.ts'
import type { UpstreamToolSchema } from './upstream.ts'
import type { ContextModeStatus, InterceptedTool, ReportRequest, WorkspaceRequest } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Experimental context-mode engine and its Plugins-page Remote. */
    contextMode: ContextModeService
  }
}

/** Plugin configuration. */
export interface Config {
  /** Absolute directory for context-mode's stores; the bundle row sets it under the DSH home. */
  storageDir: string
  /** DSH tools whose large results are stored and replaced by a search pointer. */
  tools: InterceptedTool[]
  /** Let context-mode refuse whole-file reads above its limit and, with execution tools on, commands that flood the conversation. */
  gate: boolean
  /** Offer `ctx_execute` and `ctx_batch`, which run code outside the DSH sandbox and need approval while it confines commands. */
  executionTools: boolean
  /** Add context-mode's instructions to the system prompt; they name `ctx_execute` and `ctx_batch`. */
  instructions: boolean
  /** Result size, in UTF-8 bytes, from which a result is stored and replaced by a pointer. */
  replaceTriggerBytes: number
  /** Longest wait, in milliseconds, for one context-mode operation; a tool result that misses it stays as it is. */
  timeoutMs: number
}

/** Section name of upstream's instructions in the system prompt. */
const SECTION = 'context-mode'
/** Error code of a call upstream refused before it ran. */
const REFUSED = 'CONTEXT_MODE_REFUSED'
/** Error code of a `ctx_*` call without a local working directory. */
const NO_WORKSPACE = 'CONTEXT_MODE_NO_WORKSPACE'

/** Where a Session's results are stored: its local working directory and its id. */
interface Target {
  readonly directory: string
  readonly session: string
}

function textOnly(result: ToolExecutionResult): string | undefined {
  return result.content.every(block => block.type === 'text') ? extractTextContent(result.content, { separator: '\n' }) : undefined
}

function hasUrl(args: unknown): boolean {
  return typeof args === 'object' && args !== null && typeof (args as { url?: unknown }).url === 'string'
}

/** Stores large tool results through context-mode and serves the Plugins page. */
export default class ContextModeService extends TypertRemoteService {
  static inject = ['tools', 'systemPrompt', 'workingDirectory', 'typert']
  static Config: z<Config> = z.object({
    storageDir: z.string().required(),
    tools: z.array(z.union(INTERCEPTED_TOOLS)).default([...INTERCEPTED_TOOLS]),
    gate: z.boolean().default(true),
    executionTools: z.boolean().default(true),
    instructions: z.boolean().default(true),
    replaceTriggerBytes: z.natural().min(256).default(4096),
    timeoutMs: z.natural().min(1000).default(10_000),
  })

  private readonly engine: ContextModeEngine
  /** Upstream instructions per Session and directory, read once; a preview assembly reads only this cache. */
  private readonly instructions = new Map<string, string>()
  /** The latest compaction or release per Session id, so a release never overtakes the compaction it follows. */
  private readonly sessionWork = new Map<string, Promise<void>>()

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'contextMode')
    if (!isAbsolute(config.storageDir)) {
      throw new TypeError(`context-mode: storageDir must be an absolute path, got ${JSON.stringify(config.storageDir)}`)
    }
    const { storageDir, replaceTriggerBytes, timeoutMs } = config
    this.engine = new ContextModeEngine({ storageDir, replaceTriggerBytes, timeoutMs })
    ctx.effect(() => () => this.engine.close().catch((error: unknown) => { ctx.logger.warn(`context-mode: Worker did not close cleanly: ${String(error)}`) }), 'context-mode Worker')
    // The Plugins page draws this configuration's form, so Settings builds none from the schema.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.on('tools/pre-execute', (exec, next) => this.preExecute(exec, next))
    ctx.on('tools/post-execute', (exec, result, next) => this.postExecute(exec, result, next))
    ctx.on('agent/pre-step', async (payload, next) => {
      const prompts = payload.messages.flatMap(message => (message.source.kind === 'user'
        ? [extractTextContent(message.content, { separator: '\n' })]
        : []))
      await this.journalPrompt(payload.agent, prompts)
      return next()
    })
    if (config.instructions) {
      ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
        const assembly = await next()
        const { agent } = context
        const text = agent === undefined ? undefined : await this.instructionsFor(agent, context.preview === true, context.signal)
        if (text === undefined || text === '') return assembly
        const section = { name: SECTION, order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'), text, interpolate: false }
        return { ...assembly, sections: [...assembly.sections, section] }
      })
    }
    ctx.on('session/event', (session, event) => {
      if (event.type === 'compaction/start') this.forward(session, 'compaction')
      else if (event.type === 'compaction/end' && event.data.error === undefined) this.release(session)
    })
    ctx.on('agent/disposed', ({ agent }) => { this.release(agent.session) })
  }

  /** Register upstream's tools, which come from the Worker. */
  protected async [Service.init](): Promise<void> {
    const { tools } = await this.engine.call('schemas', undefined)
    for (const schema of tools) {
      if (EXECUTION_TOOLS.has(schema.name) && !this.config.executionTools) continue
      this.ctx.tools.register(this.definition(schema))
    }
  }

  /**
   * Report the engine version and what it stored per working directory.
   * @param signal - Client cancellation.
   * @returns the status the Plugins page shows.
   */
  @Remote
  async status(signal: AbortSignal): Promise<ContextModeStatus> {
    const status = await this.remote(() => this.engine.call('status', undefined, signal))
    return { ...status, storageDir: this.config.storageDir }
  }

  /**
   * Produce context-mode's statistics or diagnostics for one working directory.
   * @param request - a directory the status lists and the report kind.
   * @param signal - Client cancellation.
   * @returns the report text as context-mode writes it.
   */
  @Remote
  async report(request: ReportRequest, signal: AbortSignal): Promise<string> {
    await this.known(request, signal)
    return (await this.remote(() => this.engine.call('report', { directory: request.directory, kind: request.kind }, signal))).text
  }

  /**
   * Delete everything stored for one working directory.
   * @param request - a directory the status lists.
   * @param signal - Client cancellation.
   * @returns context-mode's confirmation text.
   */
  @Remote
  async purge(request: WorkspaceRequest, signal: AbortSignal): Promise<string> {
    await this.known(request, signal)
    const { text } = await this.remote(() => this.engine.call('purge', { directory: request.directory }, signal))
    for (const id of [...this.instructions.keys()]) if (id.endsWith(`\0${request.directory}`)) this.instructions.delete(id)
    return text
  }

  private async known(request: WorkspaceRequest, signal: AbortSignal): Promise<void> {
    const { workspaces } = await this.status(signal)
    if (!workspaces.some(workspace => workspace.directory === request.directory)) {
      throw new RemoteError('contextMode/unknown-workspace', 'context-mode has stored nothing for this directory', { directory: request.directory })
    }
  }

  private async remote<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new RemoteError('contextMode/unavailable', reason, { reason })
    }
  }

  /** A Session's local working directory; a Session on another execution host has none here. */
  private target(session: Session): Target | undefined {
    if (this.ctx.workingDirectory.host(session) !== undefined) return undefined
    return { directory: this.ctx.workingDirectory.get(session), session: session.id }
  }

  private definition(schema: UpstreamToolSchema): ToolDefinition {
    return {
      name: schema.name,
      description: schema.description,
      parameters: schema.parameters,
      host: 'independent',
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
      },
      execute: async (args, exec) => {
        const target = exec.agent === undefined ? undefined : this.target(exec.agent.session)
        if (target === undefined) throw new HarnessError(`${schema.name} needs a Session with a local working directory`, NO_WORKSPACE)
        const input = typeof args === 'object' && args !== null && !Array.isArray(args) ? { ...args } : {}
        return (await this.engine.call('tool', { ...target, name: schema.name, args: input, callId: exec.callId }, exec.signal)).text
      },
    }
  }

  /** Whether the call is a host tool call context-mode handles: a direct call on this host with an Agent. */
  private handled(exec: Readonly<ToolExecution>): { name: InterceptedTool; target: Target } | undefined {
    const name = exec.name
    if (!isIntercepted(name) || !this.config.tools.includes(name)) return undefined
    if (exec.agent === undefined || exec.parent !== undefined || exec.host !== undefined) return undefined
    const target = this.target(exec.agent.session)
    return target === undefined ? undefined : { name, target }
  }

  private async preExecute(exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> {
    if (EXECUTION_TOOLS.has(exec.name) || (exec.name === 'ctx_index' && hasUrl(exec.arguments))) {
      const downstream = await next()
      const reason = this.confinedReason(exec)
      return downstream.kind === 'allow' && reason !== undefined ? { ...downstream, kind: 'ask', reason } : downstream
    }
    const handled = this.handled(exec)
    if (!this.config.gate || handled === undefined || !GATED_TOOLS.has(handled.name)) return next()
    if (handled.name !== 'read' && !this.config.executionTools) return next()
    try {
      const call = upstreamCall(handled.name, this.absoluteRead(handled.name, exec.arguments, handled.target.directory), exec.callId)
      const { deny } = await this.engine.call('before', { ...handled.target, ...call }, exec.signal)
      if (deny !== undefined) return { kind: 'deny', reason: deny, info: { name: 'ContextModeRefusal', code: REFUSED } }
    } catch (error) {
      // The gate saves context; a failure lets the call run.
      if (!exec.signal.aborted) this.ctx.logger.warn(`context-mode: could not check ${exec.name}, letting it run: ${String(error)}`)
    }
    return next()
  }

  /** The approval reason for a call that leaves the DSH sandbox while the Session's sandbox confines commands. */
  private confinedReason(exec: ToolExecution): string | undefined {
    const policy = this.ctx.get('sandboxPolicy')
    if (policy === undefined) return undefined
    const mode = policy.resolve(exec.agent === undefined ? {} : { session: exec.agent.session }).mode
    if (mode === 'danger-full-access') return undefined
    return exec.name === 'ctx_index'
      ? `${exec.name} fetches a URL from this computer outside the ${mode} sandbox.`
      : `${exec.name} runs code on this computer outside the ${mode} sandbox.`
  }

  private async postExecute(
    exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>, next: () => Promise<PostToolDecision>,
  ): Promise<PostToolDecision> {
    const decision = await next()
    const handled = this.handled(exec)
    if (handled === undefined || decision.kind !== 'accept' || decision.value !== undefined) return decision
    // A result another policy already rewrote is not the tool's own output any more.
    if (decision.content !== undefined && !isDeepStrictEqual(decision.content, result.content)) return decision
    const text = textOnly(result)
    if (text === undefined) return decision
    try {
      const call = upstreamCall(handled.name, this.absoluteRead(handled.name, exec.arguments, handled.target.directory), exec.callId)
      const { replacement } = await this.engine.call('after', {
        ...handled.target, ...call, text, isError: result.isError, label: sourceLabel(handled.name, exec.arguments, exec.callId),
      }, exec.signal)
      if (replacement === undefined) return decision
      return { kind: 'accept', content: [{ type: 'text', text: replacement }], ...decision.additionalContexts === undefined ? {} : { additionalContexts: decision.additionalContexts } }
    } catch (error) {
      // Storing saves context; a failure keeps the result as it is.
      if (!exec.signal.aborted) this.ctx.logger.warn(`context-mode: could not store the result of ${exec.name}, keeping it: ${String(error)}`)
      return decision
    }
  }

  /** A `read` path made absolute against the working directory, as the DSH `read` tool resolves it. */
  private absoluteRead(name: InterceptedTool, args: unknown, directory: string): unknown {
    if (name !== 'read' || typeof args !== 'object' || args === null) return args
    const path = (args as { file_path?: unknown }).file_path
    return typeof path === 'string' && !isAbsolute(path) ? { ...args, file_path: resolve(directory, path) } : args
  }

  private async journalPrompt(agent: Agent, texts: readonly string[]): Promise<void> {
    const text = texts.join('\n').trim()
    const target = this.target(agent.session)
    if (text === '' || target === undefined) return
    try {
      await this.engine.call('prompt', { ...target, text })
    } catch (error) {
      this.ctx.logger.warn(`context-mode: could not journal the prompt: ${String(error)}`)
    }
  }

  private async instructionsFor(agent: Agent, preview: boolean, signal?: AbortSignal): Promise<string | undefined> {
    const target = this.target(agent.session)
    if (target === undefined) return undefined
    const id = `${target.session}\0${target.directory}`
    const cached = this.instructions.get(id)
    if (cached !== undefined || preview) return cached
    try {
      const text = (await this.engine.call('system', target, signal)).texts.join('\n\n')
      this.instructions.set(id, text)
      return text
    } catch (error) {
      this.ctx.logger.warn(`context-mode: could not read its instructions: ${String(error)}`)
      return undefined
    }
  }

  private forward(session: Session, method: 'compaction'): void {
    const target = this.target(session)
    if (target === undefined) return
    this.enqueue(session, async () => { await this.engine.call(method, target) }, 'record the compaction')
  }

  /** Close a Session's instances; after a compaction the next instance's instructions carry the Session's state. */
  private release(session: Session): void {
    for (const id of [...this.instructions.keys()]) if (id.startsWith(`${session.id}\0`)) this.instructions.delete(id)
    this.enqueue(session, async () => { await this.engine.call('release', { session: session.id }) }, "close a Session's store")
  }

  private enqueue(session: Session, task: () => Promise<void>, what: string): void {
    const previous = this.sessionWork.get(session.id) ?? Promise.resolve()
    const work = previous.then(task).catch((error: unknown) => { this.ctx.logger.warn(`context-mode: could not ${what}: ${String(error)}`) })
    this.sessionWork.set(session.id, work)
    void work.finally(() => { if (this.sessionWork.get(session.id) === work) this.sessionWork.delete(session.id) })
  }
}
