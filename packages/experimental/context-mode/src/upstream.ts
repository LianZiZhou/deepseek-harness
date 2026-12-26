/**
 * One context-mode instance per Session and working directory, opened through the package's unmodified OpenCode 2
 * plugin entry. Runs only inside the Worker: the instance reads its store location from the Worker's environment and
 * uses synchronous SQLite.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { setup } from 'context-mode'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** An upstream failure the Host reports instead of the instance's own result. */
export const UPSTREAM_FAILED = 'CONTEXT_MODE_UPSTREAM_FAILED'

/** Upstream tools this package never offers: `ctx_upgrade` would replace the pinned dependency. */
const WITHHELD_TOOLS: ReadonlySet<string> = new Set(['ctx_upgrade'])

const toolSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  input: z.record(z.string(), z.unknown()),
  execute: z.custom<(input: unknown, context: unknown) => Promise<unknown>>(value => typeof value === 'function'),
})
const toolResultSchema = z.object({ content: z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }))]) })
const hookNames = ['tool.execute.before', 'tool.execute.after', 'session.prompt', 'session.context', 'session.compaction'] as const
type HookName = typeof hookNames[number]
type Hook = (input: Record<string, unknown>) => Promise<void>

/** An upstream tool as the model sees it. */
export interface UpstreamToolSchema {
  readonly name: string
  readonly description: string
  /** JSON Schema of the arguments. */
  readonly parameters: Record<string, unknown>
}

/** A host tool call in the names and argument fields upstream's OpenCode adapter reads. */
export interface UpstreamCall {
  readonly tool: string
  readonly input: Record<string, unknown>
  readonly callId: string
}

function textOf(content: z.infer<typeof toolResultSchema>['content']): string {
  return typeof content === 'string' ? content : content.map(block => block.text ?? '').join('\n')
}

/** One opened context-mode instance. */
export class UpstreamInstance {
  private constructor(
    private readonly session: string,
    private readonly tools: ReadonlyMap<string, z.infer<typeof toolSchema>>,
    private readonly hooks: ReadonlyMap<HookName, Hook>,
    private readonly stop: AbortController,
    private readonly disposeUpstream: () => void,
  ) {}

  /**
   * Open an instance for one Session in one directory.
   * @param directory - absolute working directory; upstream derives its project and worktree from it.
   * @param session - DSH Session id, which upstream journals under and `ctx_resume` reads.
   * @returns the instance with every upstream tool and hook it registered.
   * @throws {HarnessError} `CONTEXT_MODE_UPSTREAM_FAILED` when the entry registers an unexpected tool or misses a hook.
   */
  static async open(directory: string, session: string): Promise<UpstreamInstance> {
    const tools = new Map<string, z.infer<typeof toolSchema>>()
    const hooks = new Map<HookName, Hook>()
    const stop = new AbortController()
    const register = (prefix: string) => (name: string, listener: (input: never) => Promise<void>): Promise<void> => {
      const key = `${prefix}.${name}`
      if ((hookNames as readonly string[]).includes(key)) hooks.set(key as HookName, listener as Hook)
      return Promise.resolve()
    }
    const dispose = await setup({
      location: { directory },
      tool: {
        transform: (edit) => {
          edit({ add: (raw) => {
            const parsed = toolSchema.safeParse(raw)
            if (!parsed.success) throw new HarnessError(`context-mode registered an unreadable tool: ${parsed.error.message}`, UPSTREAM_FAILED)
            if (!WITHHELD_TOOLS.has(parsed.data.name)) tools.set(parsed.data.name, parsed.data)
          } })
          return Promise.resolve()
        },
        hook: register('tool'),
      },
      session: { hook: register('session') },
      // Upstream subscribes to step-finish events for its cost rows; DSH reports usage itself, so none arrive.
      event: {
        subscribe: options => ({
          async *[Symbol.asyncIterator]() {
            await new Promise((resolve) => { options.signal.addEventListener('abort', resolve, { once: true }) })
          },
        }),
      },
    })
    const missing = hookNames.filter(name => !hooks.has(name))
    if (missing.length > 0) {
      dispose()
      throw new HarnessError(`context-mode did not register ${missing.join(', ')}`, UPSTREAM_FAILED)
    }
    return new UpstreamInstance(session, tools, hooks, stop, dispose)
  }

  /**
   * List upstream's tools without `ctx_upgrade`.
   * @returns the tools the model may call, in upstream order.
   */
  schemas(): UpstreamToolSchema[] {
    return [...this.tools.values()].map(tool => ({ name: tool.name, description: tool.description, parameters: tool.input }))
  }

  /**
   * Run one upstream tool.
   * @param name - a name {@link schemas} lists.
   * @param args - the model's arguments; upstream validates them and answers invalid ones with a line of text.
   * @param callId - the DSH call id.
   * @returns the tool's text result.
   * @throws {HarnessError} `CONTEXT_MODE_UPSTREAM_FAILED` for an unknown tool or an unreadable result.
   */
  async tool(name: string, args: Record<string, unknown>, callId: string): Promise<string> {
    const tool = this.tools.get(name)
    if (tool === undefined) throw new HarnessError(`context-mode has no tool ${name}`, UPSTREAM_FAILED)
    const result = toolResultSchema.safeParse(await tool.execute(args, { sessionID: this.session, signal: this.stop.signal, id: callId }))
    if (!result.success) throw new HarnessError(`context-mode returned an unreadable ${name} result`, UPSTREAM_FAILED)
    return textOf(result.data.content)
  }

  /**
   * Ask upstream whether a host call may run.
   * @param call - the host call before it runs.
   * @returns upstream's refusal text, or `undefined` when the call may run.
   */
  async before(call: UpstreamCall): Promise<string | undefined> {
    try {
      await this.hook('tool.execute.before')({ tool: call.tool, sessionID: this.session, id: call.callId, input: call.input })
      return undefined
    } catch (error) {
      // Upstream's OpenCode adapter refuses a call by throwing its reason.
      if (error instanceof Error) return error.message
      throw error
    }
  }

  /**
   * Let upstream store a host call's result.
   * @param call - the host call that produced the result.
   * @param text - the result's text.
   * @param isError - whether the call failed; upstream journals a failure and never replaces it.
   * @returns upstream's replacement text, or `undefined` when the result stays as it is.
   */
  async after(call: UpstreamCall, text: string, isError: boolean): Promise<string | undefined> {
    const input: Record<string, unknown> = {
      tool: call.tool, sessionID: this.session, id: call.callId, input: call.input,
      ...isError ? { status: 'error', error: { message: text } } : { status: 'completed', result: { content: [{ type: 'text', text }] } },
    }
    await this.hook('tool.execute.after')(input)
    const replaced = toolResultSchema.safeParse(input.result)
    if (isError || !replaced.success) return undefined
    const output = textOf(replaced.data.content)
    return output === text ? undefined : output
  }

  /**
   * Journal a user prompt.
   * @param text - one user prompt, journaled as the Session's latest request.
   */
  async prompt(text: string): Promise<void> {
    // 上游在后台写提示日志。先等待该会话缓存的初始化结果，确保首次绑定时数据库已就绪。
    await this.system()
    await this.hook('session.prompt')({ sessionID: this.session, prompt: { text } })
  }

  /**
   * Read upstream's system instructions.
   * @returns the system instructions upstream adds for this Session; the same text on every call.
   */
  async system(): Promise<string[]> {
    const request: { sessionID: string; system: { type: string; text: string }[] } = { sessionID: this.session, system: [] }
    await this.hook('session.context')(request)
    return request.system.map(entry => entry.text)
  }

  /** Mark a compaction as pending, so the next instance's instructions carry the Session's state. */
  async compaction(): Promise<void> {
    await this.hook('session.compaction')({ sessionID: this.session })
  }

  /** Close the instance's stores. */
  close(): void {
    this.stop.abort()
    this.disposeUpstream()
  }

  private hook(name: HookName): Hook {
    return this.hooks.get(name) as Hook
  }
}

/**
 * Read the installed upstream version.
 * @returns the version of the installed context-mode package.
 */
export function upstreamVersion(): string {
  const entry = fileURLToPath(import.meta.resolve('context-mode'))
  // The package exports only its OpenCode entry, one directory below its manifest.
  const manifest = z.object({ version: z.string() }).parse(JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8')))
  return manifest.version
}
