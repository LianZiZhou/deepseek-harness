/** The catalog mounts through a real Loader composition from the row the Web bundle ships. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as ModelCatalogModule from '../src/index.ts'

let root: string | undefined
let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  vi.unstubAllGlobals()
})

/** The `model-catalog` row's config block of the Web bundle patch, as written there. */
async function webBundleRowConfig(): Promise<string[]> {
  const patch = await readFile(new URL('../../../bundle/web-app/cordis.patch.yml', import.meta.url), 'utf8')
  const lines = patch.split('\n')
  const start = lines.findIndex(line => line.trim() === 'name: \'@deepseek-ai/dsh-model-catalog-models-dev\'')
  expect(start).toBeGreaterThan(0)
  const block: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('        ') && line.trim() !== 'config:') break
    block.push(line)
  }
  return block
}

it('mounts from the Web bundle row and serves the bundled catalog until a refresh', async () => {
  const fetch = vi.fn(() => Promise.reject(new Error('offline')))
  vi.stubGlobal('fetch', fetch)
  root = await mkdtemp(join(tmpdir(), 'dsh-model-catalog-loader-'))
  const configPath = join(root, 'cordis.yml')
  const row = (await webBundleRowConfig()).map(line => line.slice(4))
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-model-catalog-models-dev'",
    ...row.map(line => line.replace(/^ {4}refreshIntervalMs: .*/u, '    refreshIntervalMs: 0')),
    `    dshHome: ${JSON.stringify(root)}`,
    '',
  ].join('\n'))
  ctx = new Context()
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const unexpectedLoaderOperation = (): never => { throw new Error('This composition does not use Node HMR operations') }
  ctx.loader.internal = {
    version: 'v2',
    loadCache: new Map(),
    register: unexpectedLoaderOperation,
    getOrCreateModuleJob: unexpectedLoaderOperation,
    resolveSync: unexpectedLoaderOperation,
    load: unexpectedLoaderOperation,
    async import(specifier: string) {
      if (specifier === '@deepseek-ai/dsh-model-catalog-models-dev') return ModelCatalogModule
      throw new Error(`Unexpected Loader import: ${specifier}`)
    },
  }
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  const catalog = ctx.get('modelCatalog')
  expect(catalog).toBeDefined()
  expect(catalog!.status()).toMatchObject({ source: 'bundled', url: 'https://models.dev/api.json', networkEnabled: true })
  expect(catalog!.hierarchy().vendors.some(vendor => vendor.vendor === 'anthropic')).toBe(true)
  await expect(catalog!.refresh()).rejects.toMatchObject({ code: 'model-catalog/fetch-failed', details: { reason: 'offline' } })
  expect(fetch).toHaveBeenCalledTimes(1)
})
