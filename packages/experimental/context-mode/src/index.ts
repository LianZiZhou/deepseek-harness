/**
 * Experimental context-mode for DeepSeek Harness. The published `context-mode` package runs unmodified in a Worker
 * through its OpenCode 2 plugin entry, one instance per Session and working directory: large `bash`, `pwsh`, `read`,
 * `grep`, and `web_fetch` results are stored and replaced by a search pointer, the model receives the `ctx_*` tools,
 * and upstream's instructions join the system prompt. 执行和路径索引先核对项目归属；代码只在受限进程中运行。
 * @see [Use this package](../README.md#use-this-package)
 * @module @deepseek-ai/dsh-context-mode
 */
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace'

import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { Session } from '@deepseek-ai/dsh-session'
import type { PostToolDecision, PreToolDecision, ToolDefinition, ToolExecution, ToolExecutionResult, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ContextModeEngine } from './engine.ts'
import { executeAnalysis } from './analysis.ts'
import { indexInput } from './index-input.ts'
import { projectAccess, projectsOf } from './project-access.ts'
import { projectStore } from './project-store.ts'
import { contextModeInstructions, toolDescription } from './tool-description.ts'
import { EXECUTION_TOOLS, GATED_TOOLS, INTERCEPTED_TOOLS, isIntercepted, sourceLabel, upstreamCall } from './mapping.ts'
import { SyncClient } from './sync-client.ts'
import { SYNC_SCHEMA_VERSION } from './sync-store.ts'
import { conflictNotice, conflictTool } from './sync-tool.ts'
import type { UpstreamToolSchema } from './upstream.ts'
import type {
  ContextModeStatus, InterceptedTool, ReportRequest, ResolveRequest, SharedDatabaseRequest, SyncConflict, SyncConflictPolicy, SyncDirectory,
  SyncOffer, SyncOverview, WorkspaceRequest, WorkspaceTotals,
} from './types.ts'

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
  /** 未单独配置的项目是否参与上下文管理。 */
  enabledByDefault: Volatile<boolean>
  /** 项目的绝对路径和显式选择。删除条目后恢复全局默认值。 */
  projectOverrides: Volatile<{
    /** 项目所在的本地绝对路径。 */
    directory: string
    /** 是否为此项目采集上下文并替换较长的结果。 */
    enabled: boolean
  }[]>
  /** DSH tools whose large results are stored and replaced by a search pointer. */
  tools: InterceptedTool[]
  /** Let context-mode refuse whole-file reads above its limit and, with execution tools on, commands that flood the conversation. */
  gate: Volatile<boolean>
  /** 启用只读的代码执行和批处理。无法隔离执行的主机不直接运行代码。 */
  executionTools: Volatile<boolean>
  /** 一次分析或一批命令可用的总毫秒数。 */
  executionTimeoutMs: number
  /** 结束受限进程时等待正常退出的毫秒数。 */
  executionGraceMs: number
  /** 单次执行的输出或路径索引的输入字节上限。 */
  executionMaxBytes: number
  /** Add context-mode's instructions to the system prompt; they name `ctx_execute` and `ctx_batch`. */
  instructions: Volatile<boolean>
  /** Result size, in UTF-8 bytes, from which a result is stored and replaced by a pointer. */
  replaceTriggerBytes: Volatile<number>
  /** Longest wait, in milliseconds, for one context-mode operation; a tool result that misses it stays as it is. */
  timeoutMs: number
  /** 未单独配置的项目是否与共享数据库同步。项目还须启用上下文管理。 */
  syncByDefault: Volatile<boolean>
  /** 各项目对同步的显式选择，继承规则与 projectOverrides 相同。 */
  syncOverrides: Volatile<{
    /** 项目所在的本地绝对路径。 */
    directory: string
    /** 是否同步此项目。 */
    enabled: boolean
  }[]>
  /** 两侧都改过同一文档时，等待用户选择，或交给模型在下次会话中处理。 */
  syncConflicts: Volatile<SyncConflictPolicy>
  /** 其他程序存放 context-mode 数据库的绝对路径。未设置时依次使用 CONTEXT_MODE_DATA_DIR 和 `~/.context-mode`。 */
  sharedDir?: string
  /** 会话开始前等待同步的最长毫秒数；超时后会话先开始，同步继续进行。 */
  syncWaitMs: number
}

/** 当前服务实例使用的同一批设置；字段变化后由加载器重启实例。 */
type ResolvedConfig = { [K in keyof Config]: Config[K] extends Volatile<infer T> ? T : Config[K] }

/** 建立 DSH 侧索引时使用的会话标识；此会话不写入日志。 */
const SYNC_SESSION = 'dsh-sync'
/** 系统提示中冲突提示的段落名。 */
const CONFLICT_SECTION = 'context-mode-conflicts'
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

function overridesOf(rows: readonly { readonly directory: string; readonly enabled: boolean }[]): Map<string, boolean> {
  const overrides = new Map<string, boolean>()
  for (const { directory, enabled } of rows) {
    if (!isAbsolute(directory) || overrides.has(resolve(directory))) {
      throw new TypeError(`context-mode: expected distinct absolute project directories, got ${JSON.stringify(directory)}`)
    }
    overrides.set(resolve(directory), enabled)
  }
  return overrides
}

/** 与上游相同：相对路径和 `~` 以主目录为基准。共享目录不能与 DSH 自己的存储重叠。 */
function sharedDirectory(config: Pick<Config, 'sharedDir' | 'storageDir'>): string {
  const inherited = process.env.CONTEXT_MODE_DATA_DIR
  const path = config.sharedDir
    ?? (inherited ? resolve(homedir(), inherited.replace(/^~(?=$|[\\/])[\\/]?/u, '')) : join(homedir(), '.context-mode'))
  const inside = (root: string, target: string) => !relative(root, target).startsWith('..') && !isAbsolute(relative(root, target))
  if (!isAbsolute(path) || inside(path, config.storageDir) || inside(config.storageDir, path)) {
    throw new TypeError(`context-mode: sharedDir must be an absolute path outside storageDir, got ${JSON.stringify(path)}`)
  }
  return path
}

function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason as Error)
    else signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
  })
}

/** Stores large tool results through context-mode and serves the Plugins page. */
export default class ContextModeService extends TypertRemoteService {
  static inject = ['tools', 'systemPrompt', 'workingDirectory', 'typert']
  static Config = z.object({
    storageDir: z.string().required(),
    enabledByDefault: z.boolean().default(true).volatile(),
    projectOverrides: z.array(z.object({ directory: z.string().required(), enabled: z.boolean().required() })).default([]).volatile(),
    tools: z.array(z.union(INTERCEPTED_TOOLS)).default([...INTERCEPTED_TOOLS]),
    gate: z.boolean().default(true).volatile(),
    executionTools: z.boolean().default(true).volatile(),
    executionTimeoutMs: z.natural().min(1).max(600_000).default(600_000),
    executionGraceMs: z.natural().default(1_000),
    executionMaxBytes: z.natural().min(1).default(8_388_608),
    instructions: z.boolean().default(true).volatile(),
    replaceTriggerBytes: z.natural().min(256).default(4096).volatile(),
    timeoutMs: z.natural().min(1000).default(10_000),
    syncByDefault: z.boolean().default(false).volatile(),
    syncOverrides: z.array(z.object({ directory: z.string().required(), enabled: z.boolean().required() })).default([]).volatile(),
    syncConflicts: z.union(['ask', 'agent']).default('ask').volatile(),
    sharedDir: z.string(),
    syncWaitMs: z.natural().default(5_000),
  })

  private readonly config: ResolvedConfig
  private readonly engine: ContextModeEngine
  private readonly overrides: ReadonlyMap<string, boolean>
  private readonly syncOverrides: ReadonlyMap<string, boolean>
  private readonly sharedDir: string
  private readonly sync: SyncClient
  /** 每个目录进行中的合并；同时到达的会话共用一次。 */
  private readonly syncing = new Map<string, Promise<SyncDirectory>>()
  /** 会话开始时等待模型处理的冲突数，在会话内保持不变。 */
  private readonly conflictCounts = new Map<string, number>()
  /** Upstream instructions per Session and directory, read once; a preview assembly reads only this cache. */
  private readonly instructions = new Map<string, string>()
  /** The latest compaction or release per Session id, so a release never overtakes the compaction it follows. */
  private readonly sessionWork = new Map<string, Promise<void>>()

  constructor(ctx: Context, input: Config) {
    super(ctx, 'contextMode')
    const config: ResolvedConfig = {
      ...input,
      enabledByDefault: input.enabledByDefault.get(),
      projectOverrides: [...input.projectOverrides.get()],
      gate: input.gate.get(),
      executionTools: input.executionTools.get(),
      instructions: input.instructions.get(),
      replaceTriggerBytes: input.replaceTriggerBytes.get(),
      syncByDefault: input.syncByDefault.get(),
      syncOverrides: [...input.syncOverrides.get()],
      syncConflicts: input.syncConflicts.get(),
    }
    this.config = config
    if (!isAbsolute(config.storageDir)) {
      throw new TypeError(`context-mode: storageDir must be an absolute path, got ${JSON.stringify(config.storageDir)}`)
    }
    const { storageDir, replaceTriggerBytes, timeoutMs } = config
    this.overrides = overridesOf(config.projectOverrides)
    this.syncOverrides = overridesOf(config.syncOverrides)
    this.sharedDir = sharedDirectory(config)
    this.engine = new ContextModeEngine({ storageDir, replaceTriggerBytes, timeoutMs })
    ctx.effect(() => () => this.engine.close().catch((error: unknown) => { ctx.logger.warn(`context-mode: Worker did not close cleanly: ${String(error)}`) }), 'context-mode Worker')
    this.sync = new SyncClient({ storageDir, sharedDir: this.sharedDir, timeoutMs })
    ctx.effect(() => () => this.sync.close().catch((error: unknown) => { ctx.logger.warn(`context-mode: sync Worker did not close cleanly: ${String(error)}`) }), 'context-mode sync Worker')
    // The Plugins page draws this configuration's form, so Settings builds none from the schema.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    // Worker 阈值和工具注册在启动时确定，同一次保存的设置必须一起生效。
    ctx.on('loader/volatile-update', () => {
      void ctx.fiber.restart().catch((error: unknown) => { ctx.logger.error(error) })
    })
    ctx.on('tools/pre-execute', (exec, next) => this.preExecute(exec, next))
    ctx.on('tools/post-execute', (exec, result, next) => this.postExecute(exec, result, next))
    ctx.on('agent/pre-step', async (payload, next) => {
      const prompts = payload.messages.flatMap(message => (message.source.kind === 'user'
        ? [extractTextContent(message.content, { separator: '\n' })]
        : []))
      await this.journalPrompt(payload.agent, prompts)
      return next()
    })
    ctx.on('agent/created', async ({ agent, signal }) => { await this.syncBeforeSession(agent, signal) })
    if (config.syncConflicts === 'agent') {
      ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
        const assembly = await next()
        const count = agent === undefined ? undefined : this.conflictCounts.get(agent.session.id)
        if (count === undefined) return assembly
        const section = { name: CONFLICT_SECTION, order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'), text: conflictNotice(count), interpolate: false }
        return { ...assembly, sections: [...assembly.sections, section] }
      })
    }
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
    ctx.on('agent/disposed', ({ agent }) => {
      this.conflictCounts.delete(agent.session.id)
      this.release(agent.session)
    })
  }

  /** Register upstream's tools, which come from the Worker. */
  protected async [Service.init](): Promise<void> {
    const { tools } = await this.engine.call('schemas', undefined)
    for (const schema of tools) {
      if (EXECUTION_TOOLS.has(schema.name) && !this.config.executionTools) continue
      this.ctx.tools.register(this.definition(schema))
    }
    if (this.config.syncConflicts === 'agent') this.ctx.tools.register(this.conflictDefinition())
  }

  /**
   * Report the engine version and what it stored per working directory.
   * @param signal - Client cancellation.
   * @returns the status the Plugins page shows.
   */
  @Remote
  async status(signal: AbortSignal): Promise<ContextModeStatus> {
    const status = await this.remote(() => this.engine.call('status', undefined, signal))
    return { ...status, workspaces: this.listed(status.workspaces), storageDir: this.config.storageDir }
  }

  /** 设置页显示的全部目录：已有统计的、登记为工作区的、单独设置过的和处理失败的。 */
  private listed(totals: readonly WorkspaceTotals[]): WorkspaceTotals[] {
    const workspaces = [...totals]
    const stored = new Set(workspaces.map(row => row.directory))
    const projects = new Set(projectsOf(this.ctx).map(project => project.path))
    for (const directory of [...this.overrides.keys(), ...this.syncOverrides.keys()]) projects.add(directory)
    for (const directory of this.engine.failures.keys()) projects.add(directory)
    for (const directory of projects) {
      if (stored.has(directory)) continue
      workspaces.push({ directory, calls: 0, replaced: 0, originalBytes: 0, pointerBytes: 0, updatedAt: 0, purgeBlocked: true })
    }
    return workspaces.map((row) => {
      const failure = this.engine.failures.get(row.directory)
      if (!failure) return row
      const health = row.updatedAt ? { ...failure, lastSuccessAt: row.updatedAt } : failure
      return { ...row, health }
    })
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

  /**
   * 列出共享目录中的数据库和每个项目的同步状态。
   * @param signal - 客户端取消信号。
   * @returns 设置页的同步概览。
   */
  @Remote
  async syncOverview(signal: AbortSignal): Promise<SyncOverview> {
    return this.remote(async () => {
      const directories = await this.syncStates(await this.directories(signal), signal)
      const { detected, databases } = await this.sync.call('databases', undefined, signal)
      const active = new Set(directories.filter(row => row.enabled).map(row => row.databaseKey))
      return {
        sharedDir: this.sharedDir, detected, schemaVersion: SYNC_SCHEMA_VERSION, directories,
        databases: databases.map(row => active.has(row.key) ? { ...row, deleteBlocked: 'syncing' as const } : row),
      }
    })
  }

  /**
   * 立即同步一个目录。合并失败写入返回的状态。
   * @param request - 已开启同步的目录。
   * @param signal - 客户端取消信号；已开始的合并会继续完成。
   * @returns 同步后的状态。
   */
  @Remote
  async syncNow(request: WorkspaceRequest, signal: AbortSignal): Promise<SyncDirectory> {
    await this.syncable(request.directory, signal)
    return this.remote(() => this.merge(request.directory, true, signal))
  }

  /**
   * 读取等待选择的冲突。
   * @param request - 已开启同步的目录。
   * @param signal - 客户端取消信号。
   * @returns 两侧正文仍不相同的文档。
   */
  @Remote
  async syncConflicts(request: WorkspaceRequest, signal: AbortSignal): Promise<readonly SyncConflict[]> {
    await this.syncable(request.directory, signal)
    return this.remote(() => this.sync.call('conflicts', { directory: request.directory }, signal))
  }

  /**
   * 按选择处理冲突，再合并其余改动。
   * @param request - 目录和每个冲突保留的一侧。
   * @param signal - 客户端取消信号。
   * @returns 处理后的状态。
   */
  @Remote
  async resolveConflicts(request: ResolveRequest, signal: AbortSignal): Promise<SyncDirectory> {
    await this.syncable(request.directory, signal)
    return this.remote(async () => {
      await this.sync.call('resolve', { directory: request.directory, resolutions: [...request.resolutions] }, signal)
      return this.syncState(request.directory, signal)
    })
  }

  /**
   * 永久删除一个共享数据库。仍有目录同步或其他程序正在使用时拒绝。
   * @param request - 概览中列出的数据库。
   * @param signal - 客户端取消信号。
   */
  @Remote
  async deleteSharedDatabase(request: SharedDatabaseRequest, signal: AbortSignal): Promise<void> {
    const { key } = request
    const blocked = (await this.syncOverview(signal)).databases.find(row => row.key === key)?.deleteBlocked
    if (blocked !== undefined) throw new RemoteError('contextMode/shared-in-use', 'the shared database is in use', { key, reason: blocked })
    try {
      await this.sync.call('remove', { key }, signal)
    } catch (error) {
      if (error instanceof HarnessError && error.code === 'CONTEXT_MODE_SYNC_OPEN') {
        throw new RemoteError('contextMode/shared-in-use', error.message, { key, reason: 'open' })
      }
      const reason = error instanceof Error ? error.message : String(error)
      throw new RemoteError('contextMode/unavailable', reason, { reason })
    }
  }

  /**
   * 判断打开目录时是否提示开启同步。
   * @param request - 会话的本地工作目录。
   * @param signal - 客户端取消信号。
   * @returns 此目录启用了 context-mode、未开启同步、共享目录中已有它的记录且提示未处理时，为显示和对应的数据库；否则不显示。
   */
  @Remote
  async syncOffer(request: WorkspaceRequest, signal: AbortSignal): Promise<SyncOffer> {
    const { directory } = request
    if (!isAbsolute(directory) || !this.enabled(directory) || this.syncEnabled(directory)) return { show: false }
    const databaseKey = await this.remote(() => this.sync.call('offer', { directory }, signal))
    return databaseKey === undefined ? { show: false } : { show: true, databaseKey }
  }

  /**
   * 记录用户已处理提示，此目录不再显示。
   * @param request - 提示所属的目录。
   * @param signal - 客户端取消信号。
   */
  @Remote
  async answerSyncOffer(request: WorkspaceRequest, signal: AbortSignal): Promise<void> {
    await this.remote(() => this.sync.call('answerOffer', { directory: request.directory }, signal))
  }

  private async directories(signal: AbortSignal): Promise<string[]> {
    const { workspaces } = await this.engine.call('status', undefined, signal)
    // 首次同步就失败的目录没有统计，也可能不是工作区。
    const attempted = await this.sync.call('directories', undefined, signal)
    return [...new Set([...this.listed(workspaces).map(row => row.directory), ...attempted])]
  }

  private async syncable(directory: string, signal: AbortSignal): Promise<void> {
    const known = await this.remote(() => this.directories(signal))
    if (!known.includes(directory)) {
      throw new RemoteError('contextMode/unknown-workspace', 'context-mode does not know this directory', { directory })
    }
    if (!this.syncEnabled(directory)) {
      const reason = 'Synchronization is off for this directory.'
      throw new RemoteError('contextMode/unavailable', reason, { reason })
    }
  }

  private async syncStates(directories: readonly string[], signal: AbortSignal): Promise<SyncDirectory[]> {
    const states = await this.sync.call('states', { directories: [...directories] }, signal)
    return states.map((state, index) => {
      const directory = directories[index] as string
      return { directory, enabled: this.syncEnabled(directory), running: this.syncing.has(directory), ...state }
    })
  }

  private async syncState(directory: string, signal: AbortSignal): Promise<SyncDirectory> {
    return (await this.syncStates([directory], signal))[0] as SyncDirectory
  }

  /** 先由目录自己的 Worker 建立并核对 DSH 索引，再与共享数据库合并。 */
  private merge(directory: string, force: boolean, signal: AbortSignal): Promise<SyncDirectory> {
    let running = this.syncing.get(directory)
    if (running === undefined) {
      // 合并不随单个调用方取消：其他会话可能在等待同一次结果。
      const idle = new AbortController().signal
      running = (async () => {
        const session = `${SYNC_SESSION}-${process.pid}`
        try {
          await this.engine.call('system', { directory, session })
        } finally {
          await this.engine.call('release', { session })
        }
        const state = await this.sync.call('sync', { directory, force }, idle)
        return { directory, enabled: true, running: false, ...state }
      })().finally(() => { this.syncing.delete(directory) })
      this.syncing.set(directory, running)
    }
    return Promise.race([running, aborted(signal)])
  }

  /** 会话开始前同步；失败或超时都不阻止会话。 */
  private async syncBeforeSession(agent: Agent, signal?: AbortSignal): Promise<void> {
    const target = this.target(agent.session)
    if (target === undefined || !this.syncEnabled(target.directory)) return
    const stop = new AbortController()
    const combined = signal === undefined ? stop.signal : AbortSignal.any([stop.signal, signal])
    try {
      const state = await Promise.race([
        this.merge(target.directory, false, combined),
        delay(this.config.syncWaitMs, undefined, { signal: combined }),
      ])
      if (state === undefined) {
        this.ctx.logger.warn(`context-mode: synchronization of ${target.directory} continues after the Session starts`)
      } else if (state.failure !== undefined) {
        this.ctx.logger.warn(`context-mode: could not synchronize ${target.directory}: ${state.failure.message}`)
      } else if (state.conflicts > 0) {
        this.conflictCounts.set(agent.session.id, state.conflicts)
      }
    } catch (error) {
      if (signal?.aborted !== true) this.ctx.logger.warn(`context-mode: could not synchronize ${target.directory}: ${String(error)}`)
    } finally {
      stop.abort()
    }
  }

  private conflictDefinition(): ToolDefinition {
    const directory = (exec: ToolRunContext): string => {
      const target = exec.agent === undefined ? undefined : this.target(exec.agent.session)
      if (target === undefined || !this.syncEnabled(target.directory)) {
        throw new HarnessError('Synchronization is off for this project.', 'CONTEXT_MODE_SYNC_DISABLED')
      }
      return target.directory
    }
    return conflictTool({
      list: exec => this.sync.call('conflicts', { directory: directory(exec) }, exec.signal),
      resolve: async (exec, resolutions) => {
        await this.sync.call('resolve', { directory: directory(exec), resolutions: [...resolutions] }, exec.signal)
      },
    })
  }

  private async known(request: WorkspaceRequest, signal: AbortSignal): Promise<void> {
    const { workspaces } = await this.remote(() => this.engine.call('status', undefined, signal))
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

  /** 子目录继承最近项目的设置；嵌套的独立工作区有自己的默认值。 */
  private choice(directory: string, overrides: ReadonlyMap<string, boolean>, fallback: boolean): boolean {
    if (!overrides.size) return fallback
    let path = resolve(directory)
    const projects = projectsOf(this.ctx)
    for (;;) {
      const value = overrides.get(path)
      if (value !== undefined) return value
      const parent = dirname(path)
      if (parent === path || projects.some(project => project.path === path)) return fallback
      path = parent
    }
  }

  private enabled(directory: string): boolean {
    return this.choice(directory, this.overrides, this.config.enabledByDefault)
  }

  private syncEnabled(directory: string): boolean {
    return this.enabled(directory) && this.choice(directory, this.syncOverrides, this.config.syncByDefault)
  }

  /** A Session's local working directory; a Session on another execution host has none here. */
  private target(session: Session): Target | undefined {
    if (this.ctx.workingDirectory.host(session) !== undefined) return undefined
    const directory = this.ctx.workingDirectory.get(session)
    if (!this.enabled(directory)) return undefined
    return { directory, session: session.id }
  }

  private definition(schema: UpstreamToolSchema): ToolDefinition {
    const { properties } = schema.parameters
    const fields: Record<string, unknown> = typeof properties === 'object' && properties !== null ? { ...properties } : {}
    if (schema.name !== 'ctx_purge') {
      fields.workspace = { type: 'string', minLength: 1, description: 'Registered workspace ID or absolute root. Defaults to the current project. Other groups require one-time approval.' }
    }
    const description = toolDescription(schema)
    if (schema.name === 'ctx_execute') {
      fields.language = { type: 'string', enum: ['shell', 'javascript', 'typescript', 'python'] }
      fields.file = { type: 'string', description: 'Local input file exposed as CTX_FILE. A path in another registered workspace selects that project.' }
      // 上游允许更长的单次时限；这里只公布实际生效的上限。
      fields.timeoutMs = { type: 'integer', minimum: 1, maximum: this.config.executionTimeoutMs }
      delete fields.background
      delete fields.summary
    }
    return {
      name: schema.name,
      description,
      parameters: { ...schema.parameters, properties: fields },
      host: 'independent',
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
      },
      execute: async (args, exec) => {
        if (!exec.agent || this.ctx.workingDirectory.host(exec.agent.session) !== undefined) {
          throw new HarnessError(`${schema.name} needs a Session with a local working directory`, NO_WORKSPACE)
        }
        const target = this.target(exec.agent.session)
        if (!target) throw new HarnessError('Context mode is off for this project.', 'CONTEXT_MODE_DISABLED')
        const input: Record<string, unknown> = typeof args === 'object' && args !== null && !Array.isArray(args) ? { ...args } : {}
        const access = await projectAccess(this.ctx, exec, exec.agent, input, this.config.storageDir)
        if (!this.enabled(access.directory)) throw new HarnessError('Context mode is off for the target project.', 'CONTEXT_MODE_DISABLED')
        delete input.workspace
        if (access.file !== undefined || EXECUTION_TOOLS.has(schema.name)) {
          await this.engine.call('verify', { directory: access.directory, session: target.session }, exec.signal)
        }
        let document = false
        if (EXECUTION_TOOLS.has(schema.name)) return executeAnalysis(this.ctx, this.engine, this.config, access, input, exec)
        if (schema.name === 'ctx_index' && access.file !== undefined) {
          if (input.url !== undefined || input.content !== undefined) {
            throw new HarnessError('Provide only one of path, content, or url.', 'CONTEXT_MODE_INDEX_INPUT')
          }
          input.content = await indexInput(access, this.config.executionMaxBytes, exec.signal)
          // 指定了 source 时，同名来源可以保存多份内容；未指定时标签就是文件本身。
          document = input.source === undefined && (await stat(access.file)).isFile()
          input.source ??= document ? relative(projectStore(this.config.storageDir, access.directory).worktree, access.file).replaceAll('\\', '/') : input.path
          delete input.path
        }
        return (await this.engine.call('tool', {
          ...target, directory: access.directory, name: schema.name, args: input, callId: exec.callId, ...document ? { document } : {},
        }, exec.signal)).text
      },
    }
  }

  /** 只处理本机项目的工具，程序化调用的父任务也必须在本机。 */
  private handled(exec: Readonly<ToolExecution>): { name: InterceptedTool; target: Target } | undefined {
    const name = exec.name
    if (!isIntercepted(name) || !this.config.tools.includes(name)) return undefined
    if (exec.agent === undefined || exec.parent?.host !== undefined || exec.host !== undefined) return undefined
    const target = this.target(exec.agent.session)
    return target === undefined ? undefined : { name, target }
  }

  private async preExecute(exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> {
    if (exec.name === 'ctx_index' && hasUrl(exec.arguments)) {
      const downstream = await next()
      const reason = this.confinedReason(exec)
      return downstream.kind === 'allow' && reason !== undefined ? { ...downstream, kind: 'ask', reason } : downstream
    }
    const handled = this.handled(exec)
    // 子调用仍可在程序内处理完整结果，只有直接调用需要限制整文件读取。
    if (exec.parent || !this.config.gate || handled === undefined || !GATED_TOOLS.has(handled.name)) return next()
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
    return `${exec.name} fetches a URL from this computer outside the ${mode} sandbox.`
  }

  private async postExecute(
    exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>, next: () => Promise<PostToolDecision>,
  ): Promise<PostToolDecision> {
    const decision = await next()
    const handled = this.handled(exec)
    if (handled === undefined || decision.kind !== 'accept' || decision.value !== undefined) return decision
    // 程序化调用仅在展示对象时使用文本投影，基本类型不会使用替换后的文本。
    if (exec.parent && (result.isError || result.value === null || typeof result.value !== 'object')) return decision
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
      const { texts } = await this.engine.call('system', target, signal)
      const text = contextModeInstructions(texts, this.config.executionTools && process.platform === 'darwin')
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
