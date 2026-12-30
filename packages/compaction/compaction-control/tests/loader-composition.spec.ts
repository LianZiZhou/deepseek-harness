/** The service as the shipped bundles compose it: on the host plane, with the backend in an isolated preset realm. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader, { Group } from '@deepseek-ai/cordis-plugin-loader'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import CompactionControlService from '@deepseek-ai/dsh-compaction-control'
import { updates } from './updates.ts'

it('gives a backend in a preset realm its preferences, and followers the backend\'s progress', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-compaction-control-loader-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'cordis.yml'), `
- name: '@deepseek-ai/dsh-typert-registry'
- name: '@deepseek-ai/dsh-llm'
- id: compaction-control
  name: '@deepseek-ai/dsh-compaction-control'
  config:
    compactAt: 80%
    providers:
      openai:
        models:
          gpt-x: 272k
- id: compaction
  name: cordis:group
  group: true
  isolate:
    compaction: true
  config:
    - name: test-backend
`)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  let backend: Context | undefined
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-typert-registry', TypertRegistry],
    ['@deepseek-ai/dsh-llm', LlmRuntime],
    ['@deepseek-ai/dsh-compaction-control', CompactionControlService],
    ['test-backend', { name: 'test-backend', apply(child: Context) { backend = child } }],
  ])
  ctx.baseUrl = `${pathToFileURL(root).href}/`
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, { include: Include, group: Group })
  ctx.loader.internal = {
    version: 'v2',
    import: (specifier: string) => Promise.resolve(modules.get(specifier)),
  } as never
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(join(root, 'cordis.yml')).href } })
  await ctx.loader.await()

  const control = ctx.get('compactionControl') as CompactionControlService
  const preferences = backend?.get('compactionControl')
  expect(preferences?.summary()).toEqual({ fallback: true })
  expect(preferences?.compactAt({ provider: 'openai', model: 'gpt-x' })).toEqual({ kind: 'tokens', tokens: 272_000 })
  expect(preferences?.compactAt({ provider: 'openai', model: 'other' })).toEqual({ kind: 'percent', percent: 80 })

  const id = 'session' as SessionId
  const session: Pick<Session, 'id'> = { id }
  const { start } = updates()
  const abort = new AbortController()
  const frames = control.follow(id, abort.signal)[Symbol.asyncIterator]()
  expect((await frames.next()).value).toEqual({ kind: 'idle' })
  backend?.emit('compaction/progress', { session: session as Session, update: start() })
  expect((await frames.next()).value).toMatchObject({ kind: 'snapshot', run: { stage: 'preparing' } })
  abort.abort()
  expect((await frames.next()).done).toBe(true)
})
