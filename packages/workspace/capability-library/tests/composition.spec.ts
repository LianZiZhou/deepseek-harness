/** The shipped Web profile row's plugin, booted through the real Loader with the row's defaults over the services it reads. */
import { readFile } from 'node:fs/promises'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import CapabilityLibrary from '../src/index.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'

it('loads the web-app capability-library row and serves the library through its Remote binding', async () => {
  const patch = await readFile(new URL('../../../bundle/web-app/cordis.patch.yml', import.meta.url), 'utf8')
  const row = /- id: (capability-library)\n\s+name: '([^']+)'/.exec(patch)
  expect(row?.slice(1)).toEqual(['capability-library', '@deepseek-ai/dsh-capability-library'])
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(Loader)
  ctx.loader.builtins['capability-library'] = CapabilityLibrary
  await ctx.loader.create({ name: 'cordis:capability-library' })
  await ctx.loader.await()
  const library = ctx.get('capabilityLibrary')
  expect(library?.config).toEqual({
    usageRetentionDays: 30, projectMcpIdleMs: 600_000, projectMcpTrustPrompt: true,
    skillDiscovery: { enabled: true, customSkillDirs: [], watch: true },
    skillUpdates: { timeoutMs: 30_000, concurrency: 4 },
  })
  expect(library?.typertRemote).toBeDefined()
  expect(await library?.list({})).toEqual({ items: [] })
})
