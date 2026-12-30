/** Preparation requires the installed sherpa-onnx binding before it downloads models. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import { resolveNativeRuntime, SPEECH_RUNTIME_MISSING, SpeechRuntimeMissingError } from '../src/native-runtime.ts'
import { inspectRuntime, prepareRuntime } from '../src/runtime.ts'

const missing = vi.hoisted(() => ({ packages: new Set<string>(), failure: undefined as Error | undefined }))
vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown> & Pick<typeof import('node:module'), 'createRequire'>>()
  return { ...actual, createRequire: (path: string | URL) => {
    const require = actual.createRequire(path)
    return Object.assign((id: string): unknown => require(id), require, { resolve: (id: string) => {
      if (missing.failure) throw missing.failure
      if ([...missing.packages].some(name => id.startsWith(`${name}/`))) {
        throw Object.assign(new Error(`Cannot find module '${id}'`), { code: 'MODULE_NOT_FOUND' })
      }
      return require.resolve(id)
    } })
  } }
})

const roots: string[] = []
afterEach(async () => {
  missing.packages.clear()
  missing.failure = undefined
  vi.unstubAllGlobals()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
const target = `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`

it('resolves the binding from the platform package that sherpa-onnx loads', () => {
  expect(resolveNativeRuntime()).toMatch(new RegExp(`sherpa-onnx-${target}[\\\\/]sherpa-onnx\\.node$`))
})

it.each(['sherpa-onnx-node', `sherpa-onnx-${target}`])('reports an installation without %s as a missing local runtime', (name) => {
  missing.packages.add(name)
  expect(() => resolveNativeRuntime()).toThrow(expect.objectContaining({
    name: 'SpeechRuntimeMissingError', code: SPEECH_RUNTIME_MISSING,
    message: expect.stringContaining('not included in this installation') as string,
  }))
})

it('spells Windows as win when resolving the platform package', () => {
  missing.packages.add('sherpa-onnx-win-x64')
  expect(() => resolveNativeRuntime('win32', 'x64')).toThrow(SpeechRuntimeMissingError)
  expect(() => resolveNativeRuntime('win32', 'x64')).toThrow('(win32-x64)')
})

it('propagates resolution failures other than a missing package', () => {
  missing.failure = Object.assign(new Error('permission denied'), { code: 'EACCES' })
  expect(() => resolveNativeRuntime()).toThrow(missing.failure)
})

it('fails inspection and preparation before any download when the binding is missing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-speech-native-'))
  roots.push(root)
  const fetcher = vi.fn(async () => new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', fetcher)
  missing.packages.add('sherpa-onnx-node')
  const config = Config({ dataRoot: root }), signal = new AbortController().signal, report = vi.fn()
  await expect(inspectRuntime(config, signal)).rejects.toBeInstanceOf(SpeechRuntimeMissingError)
  await expect(prepareRuntime(new Context(), config, signal, report)).rejects.toMatchObject({ code: SPEECH_RUNTIME_MISSING })
  expect(fetcher).not.toHaveBeenCalled()
  expect(report).not.toHaveBeenCalled()
})

it('proceeds to model downloads when the binding is installed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-speech-native-'))
  roots.push(root)
  const fetcher = vi.fn(async () => new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', fetcher)
  const config = Config({ dataRoot: root, modelOrigins: ['https://example.invalid'] })
  await expect(prepareRuntime(new Context(), config, new AbortController().signal)).rejects.toMatchObject({ download: { reason: 'http', status: 503 } })
  expect(fetcher).toHaveBeenCalled()
})
