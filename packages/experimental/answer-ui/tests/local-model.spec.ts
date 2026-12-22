/** The local server's lifetime: explicit preparation, offline starts, live text, failures, and memory placement. */
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, LoggerLevel } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { LocalModel, type LocalModelConfig } from '../src/local-model.ts'
import { chooseModel, nvidiaMemory, placementOf } from '../src/machine.ts'

const SERVER = fileURLToPath(new URL('./fixtures/llama-server.mjs', import.meta.url))
const REQUEST = { title: 'Total', brief: 'Show the total.', data: '[1,2]' }
const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).toReversed()) await cleanup() })

async function fixture(config: Partial<LocalModelConfig> = {}) {
  const storageDir = await mkdtemp(join(tmpdir(), 'dsh-answer-ui-'))
  cleanups.push(() => rm(storageDir, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime)
  const open = (): LocalModel => {
    const model = new LocalModel(ctx, {
      storageDir, model: 'owner/model:Q4', server: SERVER, endpoint: '', idleMinutes: 10, contextTokens: 8_192, maxOutputTokens: 512,
      startTimeoutMs: 20_000, system: 'Write one interface.', ...config,
    })
    cleanups.push(() => model.dispose())
    return model
  }
  const log = async (name: string): Promise<unknown[]> =>
    (await readFile(join(storageDir, name), 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line))
  return { ctx, open, log, storageDir }
}

const signal = (): AbortSignal => new AbortController().signal
const prepared = async (model: LocalModel): Promise<void> => {
  model.prepare()
  await vi.waitFor(async () => { expect((await model.status()).phase).toBe('running') }, { timeout: 20_000, interval: 50 })
}

// Windows runs no script through its shebang line; the process itself is covered by the subprocess runtime's own tests.
describe.skipIf(process.platform === 'win32')('local server', () => {
  it('refuses to download from a request and names the missing step', async () => {
    const { open } = await fixture()
    const model = open()
    expect((await model.status()).phase).toBe('unprepared')
    await expect(model.generate(REQUEST, () => {}, signal())).rejects.toMatchObject({ code: 'LOCAL_UI_NOT_PREPARED' })
  })

  it('prepares once, streams the program without its fence, and starts offline afterwards', async () => {
    const { open, log, storageDir } = await fixture()
    await writeFile(join(storageDir, 'prepared.json'), '{}')
    const first = open()
    await prepared(first)
    const texts: string[] = []
    expect(await first.generate(REQUEST, (text) => { texts.push(text) }, signal())).toBe('<Stat label="Total" value={3} />')
    expect(texts.at(-1)).toBe('<Stat label="Total" value={3} />')
    expect(texts.join('')).not.toContain('```')
    await first.stop()
    expect((await first.status()).phase).toBe('standby')

    const second = open()
    expect(await second.generate({ ...REQUEST, data: '' }, () => {}, signal())).toContain('Total')
    const starts = await log('starts.log') as string[][]
    expect(starts.map(args => args.includes('--offline'))).toEqual([false, true])
    expect(starts[0]).toEqual(expect.arrayContaining(['-hf', 'owner/model:Q4', '-c', '8192']))
    const [withData, withoutData] = await log('requests.log') as { messages: { role: string; content: string }[] }[]
    expect(withData?.messages.slice(1)).toEqual([
      { role: 'user', content: 'Total\n\nShow the total.\n\nData:\n[1,2]' }, { role: 'assistant', content: '\n' },
    ])
    expect(withoutData?.messages[1]?.content).toBe('Total\n\nShow the total.')
  })

  it('reports the server output when a model cannot start', async () => {
    const { open } = await fixture({ model: 'owner/broken:Q4' })
    const model = open()
    model.prepare()
    await vi.waitFor(async () => {
      expect(await model.status()).toMatchObject({ phase: 'failed', error: expect.stringContaining('unsupported model architecture') as string })
    }, { timeout: 20_000, interval: 50 })
  })

  it('returns a cancelled call while the server is still loading', async () => {
    const { open, storageDir } = await fixture()
    await writeFile(join(storageDir, 'prepared.json'), '["owner/model:Q4"]')
    const call = new AbortController()
    const waiting = open().generate(REQUEST, () => {}, call.signal)
    call.abort(new Error('cancelled by the user'))
    await expect(waiting).rejects.toThrow('cancelled by the user')
  })

  it('stops a loading server when the plugin is turned off', async () => {
    const { open } = await fixture()
    const model = open()
    model.prepare()
    await model.dispose()
    await expect(model.generate(REQUEST, () => {}, signal())).rejects.toThrow()
  })
})

describe.skipIf(process.platform === 'win32')('a weights file', () => {
  it('needs no download, reports its size, and is loaded from its path', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'dsh-answer-ui-weights-'))
    cleanups.push(() => rm(folder, { recursive: true, force: true }))
    const file = join(folder, 'ui.gguf')
    const { open, log } = await fixture({ model: file })
    expect(await open().status()).toMatchObject({ phase: 'unprepared', placement: 'unknown' })
    await writeFile(file, 'weights')
    const model = open()
    expect(await model.status()).toMatchObject({ phase: 'standby', choice: { model: file, bytes: 7 } })
    expect(await model.generate(REQUEST, () => {}, signal())).toContain('Total')
    expect((await log('starts.log') as string[][])[0]).toEqual(expect.arrayContaining(['-m', file, '--offline']))
  })
})

describe.skipIf(process.platform === 'win32')('waiting', () => {
  it('reports the downloaded size and refuses calls while it prepares', async () => {
    const { open, storageDir } = await fixture()
    await writeFile(join(storageDir, 'part.gguf'), 'x'.repeat(5_000))
    const model = open()
    model.prepare()
    model.prepare()
    const status = await model.status()
    expect(status.phase).toBe('preparing')
    expect(status.downloadedBytes).toBeGreaterThanOrEqual(5_000)
    await expect(model.generate(REQUEST, () => {}, signal())).rejects.toMatchObject({ code: 'LOCAL_UI_PREPARING' })
  })

  it('gives up on a model that never becomes ready', async () => {
    const { open, storageDir } = await fixture({ model: 'owner/slow:Q4', startTimeoutMs: 1_000 })
    await writeFile(join(storageDir, 'prepared.json'), '["owner/slow:Q4"]')
    await expect(open().generate(REQUEST, () => {}, signal())).rejects.toMatchObject({ code: 'LOCAL_UI_START_TIMEOUT' })
  })

  it('stops an unused server and reports a stop that fails', async () => {
    const { ctx, open } = await fixture({ idleMinutes: 0.02 })
    const warnings: string[] = []
    ctx.logger.exporter({ levels: { default: LoggerLevel.WARN }, export: (message) => { warnings.push(String(message.args[0])) } })
    const model = open()
    const stop = vi.spyOn(model, 'stop').mockRejectedValueOnce(new Error('still running'))
    await prepared(model)
    await vi.waitFor(() => { expect(warnings).toContain('answer-ui: the local model did not stop: still running') }, { timeout: 5_000 })
    expect(await model.generate(REQUEST, () => {}, signal())).toContain('Total')
    await vi.waitFor(async () => { expect((await model.status()).phase).toBe('standby') }, { timeout: 5_000 })
    expect(stop).toHaveBeenCalledTimes(2)
  }, 20_000)
})

describe('a running server elsewhere', () => {
  async function endpoint(answer: (response: ServerResponse) => void): Promise<string> {
    const server = createServer((request, response) => { request.resume().once('end', () => { answer(response) }) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    cleanups.push(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() }))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('The test server has no port')
    return `http://127.0.0.1:${address.port}`
  }
  const events = (...lines: string[]) => (response: ServerResponse): void => {
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(lines.map(line => `${line}\n\n`).join(''))
  }

  it('is not prepared here', async () => {
    const model = (await fixture({ endpoint: 'http://127.0.0.1:9' })).open()
    model.prepare()
    expect(await model.status()).toMatchObject({ phase: 'external', placement: 'unknown' })
  })

  it('may be asked without a configured model name', async () => {
    const url = await endpoint(events(': keep-alive', 'data: {}', 'data: {"choices":[]}', 'data: {"choices":[{"delta":{"content":"<Divider />"}}]}', 'data: [DONE]'))
    const model = (await fixture({ endpoint: url, model: '' })).open()
    expect(await model.generate(REQUEST, () => {}, signal())).toBe('<Divider />')
  })

  it.each([
    ['refuses the request', (response: ServerResponse) => { response.writeHead(404).end() }, 'LOCAL_UI_REQUEST_FAILED', 'status 404'],
    ['reports an error', events('data: {"error":{"message":"out of memory"}}'), 'LOCAL_UI_REQUEST_FAILED', 'out of memory'],
    ['reports an error without a reason', events('data: {"error":{}}'), 'LOCAL_UI_REQUEST_FAILED', 'unknown error'],
    ['answers nothing', events('data: [DONE]'), 'LOCAL_UI_EMPTY', 'no interface'],
  ] as const)('names the problem when it %s', async (_name, answer, code, message) => {
    const model = (await fixture({ endpoint: await endpoint(answer) })).open()
    const failure = { code, message: expect.stringContaining(message) as string }
    await expect(model.generate(REQUEST, () => {}, signal())).rejects.toMatchObject(failure)
  })

  it('separates an unreachable server from a cancelled call', async () => {
    const url = await endpoint(() => {})
    const model = (await fixture({ endpoint: url })).open()
    const call = new AbortController()
    const waiting = model.generate(REQUEST, () => {}, call.signal)
    call.abort(new Error('cancelled by the user'))
    await expect(waiting).rejects.toThrow('cancelled by the user')
    const closed = (await fixture({ endpoint: 'http://127.0.0.1:1' })).open()
    await expect(closed.generate(REQUEST, () => {}, signal())).rejects.toMatchObject({ code: 'LOCAL_UI_UNREACHABLE' })
  })
})

it('names a missing server program', async () => {
  const { open, storageDir } = await fixture({ server: 'no-such-llama-server' })
  await writeFile(join(storageDir, 'prepared.json'), '["owner/model:Q4"]')
  const model = open()
  expect((await model.status()).machine.serverPath).toBeUndefined()
  await expect(model.generate(REQUEST, () => {}, signal())).rejects.toMatchObject({ code: 'LOCAL_UI_SERVER_MISSING' })
})

it('rejects a relative GGUF path', async () => {
  const { open } = await fixture({ model: 'models/ui.gguf' })
  expect(open).toThrow('a GGUF file needs an absolute path')
})

describe('weights and memory', () => {
  const GB = 1_000_000_000
  const pc = (memory: number, gpu?: number) => ({
    platform: 'linux' as const, arch: 'x64' as const, memoryBytes: memory * GB, ...gpu === undefined ? {} : { gpuBytes: gpu * GB },
  })
  const mac = (memory: number) => ({ platform: 'darwin' as const, arch: 'arm64' as const, memoryBytes: memory * GB })

  it.each([
    ['a 24 GB GPU', pc(32, 24), 'UD-Q4_K_XL', 'gpu'],
    ['an 8 GB GPU beside 16 GB', pc(16, 8), 'UD-Q4_K_XL', 'mixed'],
    ['a CPU with 32 GB', pc(32), 'UD-Q4_K_XL', 'cpu'],
    ['a CPU with 16 GB', pc(16), 'UD-IQ2_XXS', 'cpu'],
    ['a CPU with 8 GB', pc(8), 'UD-IQ2_XXS', 'insufficient'],
    ['Apple silicon with 32 GB', mac(32), 'UD-Q4_K_XL', 'gpu'],
    ['Apple silicon with 16 GB', mac(16), 'UD-IQ2_XXS', 'gpu'],
    ['Apple silicon with 8 GB', mac(8), 'UD-IQ2_XXS', 'insufficient'],
  ])('selects weights for %s', (_name, machine, weights, placement) => {
    const choice = chooseModel('', machine)
    expect(choice.model).toBe(`unsloth/Inkling-2-Mini-GGUF:${weights}`)
    expect(placementOf(choice.bytes, machine)).toBe(placement)
  })

  it.skipIf(process.platform === 'win32')('reads the memory of the largest NVIDIA GPU', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'dsh-answer-ui-gpu-'))
    cleanups.push(async () => { vi.unstubAllEnvs(); await rm(folder, { recursive: true, force: true }) })
    vi.stubEnv('PATH', `${folder}${delimiter}${process.env.PATH ?? ''}`)
    const driver = join(folder, 'nvidia-smi')
    const report = async (script: string): Promise<number | undefined> => {
      await writeFile(driver, `#!/bin/sh\n${script}\n`)
      await chmod(driver, 0o755)
      return await nvidiaMemory(signal())
    }
    expect(await report('echo 8192; echo 24576')).toBe(24_576 * 1024 * 1024)
    expect(await report('echo "No devices were found"')).toBeUndefined()
    expect(await report('exit 9')).toBeUndefined()
    await report('echo 8192')
    expect((await (await fixture()).open().status()).machine.gpuBytes).toBe(8_192 * 1024 * 1024)
  })

  it('knows the size of its own weights when they are configured by name', () => {
    const { model, bytes } = chooseModel('', pc(32))
    expect(chooseModel(model, pc(8))).toEqual({ model, bytes, automatic: false })
  })

  it('keeps a configured model whose size is unknown', () => {
    expect(chooseModel('owner/model:Q4', pc(8))).toEqual({ model: 'owner/model:Q4', automatic: false })
    expect(placementOf(undefined, pc(8))).toBe('unknown')
  })
})
