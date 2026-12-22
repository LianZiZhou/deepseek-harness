/** Owns the llama.cpp server that writes interfaces: preparation, start on demand, requests, and stop when idle. */
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { totalmem } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { errorMessage, HarnessError } from '@deepseek-ai/dsh-error'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { chooseModel, nvidiaMemory, placementOf } from './machine.ts'
import type { LocalModelStatus, Machine, ModelChoice } from './types.ts'

/** Settings of the local model. */
export interface LocalModelConfig {
  /** Absolute directory for downloaded weights. */
  readonly storageDir: string
  /** Hugging Face `repository:quantization` or an absolute GGUF path; empty selects weights by memory. */
  readonly model: string
  /** llama.cpp server program: a PATH name or an absolute path. */
  readonly server: string
  /** Base URL of a running OpenAI-compatible server; empty starts one here. */
  readonly endpoint: string
  /** Minutes without a request before the server stops. */
  readonly idleMinutes: number
  readonly contextTokens: number
  readonly maxOutputTokens: number
  readonly startTimeoutMs: number
  /** Instructions sent with every request. */
  readonly system: string
}

/** What the main model asks for. */
export interface UiRequest {
  readonly title: string
  readonly brief: string
  readonly data: string
}

/** Failure of the local model with a stable code. */
export class LocalModelError extends HarnessError {}

interface Server {
  readonly url: string
  readonly key: string
  readonly handle: SubprocessHandle
  exited: boolean
}

/** Written after the first successful start with a model, so a request never begins a download. */
const MARKER = 'prepared.json'
const LOG_BYTES = 64 * 1024
const STOP_GRACE_MS = 3_000

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', resolve)
  })
  const address = probe.address()
  await new Promise<void>((resolve) => { probe.close(() => { resolve() }) })
  /* v8 ignore next -- a TCP listener reports its address as an object */
  if (address === null || typeof address === 'string') throw new Error('No loopback port is available')
  return address.port
}

/** Sum the files of a download directory; a file that disappears meanwhile counts as zero. */
async function directoryBytes(directory: string): Promise<number> {
  /* v8 ignore next -- the first preparation creates the directory moments after it is reported as running */
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => [])
  /* v8 ignore next 2 -- a downloader renames a finished file between the two reads */
  const sizes = await Promise.all(entries.filter(entry => entry.isFile())
    .map(entry => stat(join(entry.parentPath, entry.name)).then(file => file.size, () => 0)))
  return sizes.reduce((sum, size) => sum + size, 0)
}

/** Settle a wait when its caller is cancelled; the server keeps loading for the next request. */
function rejectOnAbort(signal: AbortSignal): Promise<never> {
  const { promise, reject } = Promise.withResolvers<never>()
  const abort = (): void => { reject(signal.reason as Error) }
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  return promise
}

/** Read the generated text of one `data:` line; other lines carry none. */
function deltaOf(line: string): string {
  if (!line.startsWith('data:') || line.endsWith('[DONE]')) return ''
  const chunk = JSON.parse(line.slice(5)) as {
    readonly choices?: readonly { readonly delta?: { readonly content?: string | null } }[]
    readonly error?: { readonly message?: string }
  }
  if (chunk.error !== undefined) throw new LocalModelError(`The local model failed: ${chunk.error.message ?? 'unknown error'}`, 'LOCAL_UI_REQUEST_FAILED')
  return chunk.choices?.[0]?.delta?.content ?? ''
}

/** Remove a code fence that surrounds the whole program. */
function withoutFence(text: string): string {
  return text.replace(/^\s*```[\w-]*[ \t]*\n/, '').replace(/\n?```\s*$/, '')
}

/** One local model with at most one server process. */
export class LocalModel {
  private readonly lifetime = new AbortController()
  private server: Server | undefined
  private starting: Promise<Server> | undefined
  private machine: Promise<Machine> | undefined
  private failure: string | undefined
  private preparing = false
  private active = 0
  private idle: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly ctx: Context, private readonly config: LocalModelConfig) {
    if (config.model.endsWith('.gguf') && !isAbsolute(config.model)) {
      throw new TypeError(`answer-ui: a GGUF file needs an absolute path, got ${JSON.stringify(config.model)}`)
    }
  }

  /**
   * Describe the machine, the selected weights, and the server.
   * @returns the state the Plugins page shows.
   */
  async status(): Promise<LocalModelStatus> {
    const machine = await this.inspect()
    if (this.config.endpoint !== '') return { phase: 'external', machine, placement: 'unknown' }
    const choice = await this.choose()
    const shared = { machine, choice, placement: placementOf(choice.bytes, machine) }
    if (this.preparing) return { ...shared, phase: 'preparing', downloadedBytes: await directoryBytes(this.config.storageDir) }
    if (this.failure !== undefined) return { ...shared, phase: 'failed', error: this.failure }
    if (this.server?.exited === false) return { ...shared, phase: 'running' }
    return { ...shared, phase: await this.isPrepared(choice) ? 'standby' : 'unprepared' }
  }

  /** Download the weights if needed and load them once. Progress and failure appear in {@link status}. */
  prepare(): void {
    if (this.preparing || this.config.endpoint !== '') return
    this.preparing = true
    this.failure = undefined
    void this.start(true).then(
      () => { this.rest() },
      (error: unknown) => { if (!this.lifetime.signal.aborted) this.failure = errorMessage(error) },
    ).finally(() => { this.preparing = false })
  }

  /**
   * Write one interface.
   * @param request - what the user needs and the data to show.
   * @param onText - receives the complete program text so far.
   * @param signal - cancellation of the tool call.
   * @returns the program text.
   */
  async generate(request: UiRequest, onText: (text: string) => void, signal: AbortSignal): Promise<string> {
    if (this.preparing) throw new LocalModelError('The local model is still being prepared. Answer without an interface.', 'LOCAL_UI_PREPARING')
    this.active += 1
    clearTimeout(this.idle)
    try {
      const running = AbortSignal.any([signal, this.lifetime.signal])
      const target = this.config.endpoint === ''
        ? await Promise.race([this.start(false), rejectOnAbort(running)])
        : { url: this.config.endpoint.replace(/\/+$/, ''), key: '' }
      return await this.request(target, request, onText, running)
    } finally {
      this.active -= 1
      this.rest()
    }
  }

  /** Stop the server. @returns after its processes exit. */
  async stop(): Promise<void> {
    clearTimeout(this.idle)
    const { server } = this
    this.server = undefined
    if (server === undefined) return
    server.handle.terminate()
    await server.handle.waitForExit()
  }

  /** Refuse new work and stop the server. @returns after its processes exit. */
  async dispose(): Promise<void> {
    this.lifetime.abort(new LocalModelError('The local model was turned off', 'LOCAL_UI_CLOSED'))
    // A start in progress sees the aborted lifetime and stops its own process.
    await this.starting?.catch(() => undefined)
    await this.stop()
  }

  private rest(): void {
    clearTimeout(this.idle)
    if (this.active > 0 || this.server === undefined) return
    this.idle = setTimeout(() => {
      void this.stop().catch((error: unknown) => { this.ctx.logger.warn(`answer-ui: the local model did not stop: ${errorMessage(error)}`) })
    }, this.config.idleMinutes * 60_000)
    this.idle.unref()
  }

  private inspect(): Promise<Machine> {
    this.machine ??= (async () => {
      const { signal } = this.lifetime
      const [gpuBytes, serverPath] = await Promise.all([
        nvidiaMemory(signal),
        this.ctx.subprocess.resolveExecutable(this.config.server, undefined, signal).catch(() => undefined),
      ])
      return {
        platform: process.platform, arch: process.arch, memoryBytes: totalmem(),
        ...gpuBytes === undefined ? {} : { gpuBytes }, ...serverPath === undefined ? {} : { serverPath },
      }
    })()
    return this.machine
  }

  private async choose(): Promise<ModelChoice> {
    const choice = chooseModel(this.config.model, await this.inspect())
    if (!isAbsolute(choice.model)) return choice
    const bytes = await stat(choice.model).then(file => file.size, () => undefined)
    return bytes === undefined ? choice : { ...choice, bytes }
  }

  private async isPrepared(choice: ModelChoice): Promise<boolean> {
    if (isAbsolute(choice.model)) return choice.bytes !== undefined
    return (await this.preparedModels()).includes(choice.model)
  }

  private async preparedModels(): Promise<readonly string[]> {
    const models: unknown = JSON.parse(await readFile(join(this.config.storageDir, MARKER), 'utf8').catch(() => '[]'))
    return Array.isArray(models) ? models as readonly string[] : []
  }

  private async start(download: boolean): Promise<Server> {
    if (this.server?.exited === false) return this.server
    this.starting ??= this.launch(download).finally(() => { this.starting = undefined })
    return await this.starting
  }

  private async launch(download: boolean): Promise<Server> {
    const { storageDir, contextTokens, startTimeoutMs } = this.config
    const { signal } = this.lifetime
    signal.throwIfAborted()
    // A user may install the server after the first look.
    this.machine = undefined
    const { serverPath } = await this.inspect()
    if (serverPath === undefined) {
      throw new LocalModelError(`The program ${JSON.stringify(this.config.server)} was not found. Install llama.cpp, or set the path of llama-server in the plugin's settings.`, 'LOCAL_UI_SERVER_MISSING')
    }
    const choice = await this.choose()
    const prepared = await this.isPrepared(choice)
    if (!prepared && !download) {
      throw new LocalModelError('The local model is not prepared. The user can prepare it on the plugin\'s settings page. Answer without an interface.', 'LOCAL_UI_NOT_PREPARED')
    }
    await mkdir(storageDir, { recursive: true })
    const port = await freePort()
    const key = randomBytes(24).toString('hex')
    const handle = this.ctx.subprocess.spawn({
      argv: [
        serverPath, ...isAbsolute(choice.model) ? ['-m', choice.model] : ['-hf', choice.model, '--no-mmproj'], ...prepared ? ['--offline'] : [],
        '--host', '127.0.0.1', '--port', String(port), '-c', String(contextTokens), '-np', '1',
      ],
      cwd: storageDir, graceMs: STOP_GRACE_MS, signal,
      env: { LLAMA_CACHE: storageDir, LLAMA_API_KEY: key },
      stdio: { stdin: 'ignore', stdout: { maxBytes: LOG_BYTES }, stderr: { maxBytes: LOG_BYTES } },
    })
    const server: Server = { url: `http://127.0.0.1:${port}`, key, handle, exited: false }
    const markExited = (): void => { server.exited = true }
    void handle.done.then(markExited, markExited)
    try {
      await this.waitUntilHealthy(server, download ? undefined : startTimeoutMs)
      if (!prepared && !isAbsolute(choice.model)) await this.markPrepared(choice.model)
    } catch (error) {
      handle.terminate()
      await handle.waitForExit()
      throw error
    }
    this.server = server
    return server
  }

  private async waitUntilHealthy(server: Server, timeoutMs: number | undefined): Promise<void> {
    const deadline = timeoutMs === undefined ? Number.POSITIVE_INFINITY : performance.now() + timeoutMs
    while (true) {
      this.lifetime.signal.throwIfAborted()
      if (server.exited) {
        /* v8 ignore next -- the launch above always collects stderr */
        const log = server.handle.collected.stderr?.readFrom(0).text ?? ''
        throw new LocalModelError(`The local model could not start: ${log.trim().split('\n').slice(-3).join('\n')}`, 'LOCAL_UI_START_FAILED')
      }
      if (performance.now() > deadline) throw new LocalModelError('The local model took too long to load', 'LOCAL_UI_START_TIMEOUT')
      // The server refuses connections until it listens and answers 503 while it loads.
      const healthy = await fetch(`${server.url}/health`, { signal: AbortSignal.timeout(2_000) }).then(response => response.ok, () => false)
      if (healthy) return
      await delay(300)
    }
  }

  private async markPrepared(model: string): Promise<void> {
    const models = new Set([...await this.preparedModels(), model])
    await writeFile(join(this.config.storageDir, MARKER), `${JSON.stringify([...models])}\n`)
  }

  private async request(
    target: { readonly url: string; readonly key: string }, request: UiRequest, onText: (text: string) => void, signal: AbortSignal,
  ): Promise<string> {
    const data = request.data === '' ? '' : `\n\nData:\n${request.data}`
    const response = await fetch(`${target.url}/v1/chat/completions`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', ...target.key === '' ? {} : { authorization: `Bearer ${target.key}` } },
      body: JSON.stringify({
        // Servers with one model ignore the name; servers with several need the configured one.
        model: this.config.model === '' ? 'default' : this.config.model,
        stream: true, temperature: 0.3, max_tokens: this.config.maxOutputTokens,
        reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'none' },
        messages: [
          { role: 'system', content: this.config.system },
          { role: 'user', content: `${request.title}\n\n${request.brief}${data}` },
          // Some weights reason at length with reasoning off. llama.cpp continues a started answer, which leaves no place for it.
          ...target.key === '' ? [] : [{ role: 'assistant', content: '\n' }],
        ],
      }),
    }).catch((error: unknown) => {
      signal.throwIfAborted()
      throw new LocalModelError(`The local model did not answer at ${target.url}`, 'LOCAL_UI_UNREACHABLE', { cause: error })
    })
    if (!response.ok || response.body === null) {
      throw new LocalModelError(`The local model refused the request with status ${response.status}`, 'LOCAL_UI_REQUEST_FAILED')
    }
    let text = ''
    let rest = ''
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      rest += chunk
      const complete = rest.lastIndexOf('\n') + 1
      const added = rest.slice(0, complete).split('\n').map(line => deltaOf(line.trim())).join('')
      rest = rest.slice(complete)
      if (added === '') continue
      text += added
      onText(withoutFence(text))
    }
    const source = withoutFence(text).trim()
    if (source === '') throw new LocalModelError('The local model returned no interface', 'LOCAL_UI_EMPTY')
    return source
  }
}
