/** context-mode in the shipped headless Loader composition: a large read reaches the model as a search pointer. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/context-mode.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))
const LOG = Array.from({ length: 300 }, (_, line) => `[build] step ${line}: compiled module-${line}.ts in ${line % 17} ms`).join('\n')

it('stores a large read and offers the ctx tools and instructions to the model', async () => {
  let request: { tools: string[]; messages: unknown[] } | undefined
  const { stderr } = await runLoaderSmoke({
    label: 'context-mode headless smoke',
    tempDirPrefix: 'context-mode-e2e-',
    binScript: driver,
    libBinScript: driver,
    configPath,
    tsconfigPath: repoTsconfig,
    prepare: async (cwd) => { await writeFile(join(cwd, 'build.log'), LOG) },
    inspect: async (cwd) => {
      request = JSON.parse(await readFile(join(cwd, 'request.json'), 'utf8')) as typeof request
    },
  })
  expect(stderr).not.toContain('UNHANDLED')
  expect(request?.tools).toEqual(expect.arrayContaining(['ctx_search', 'ctx_execute', 'ctx_index']))
  expect(request?.tools).not.toContain('ctx_upgrade')
  const result = JSON.stringify(request?.messages.at(-1))
  expect(result).toContain('ctx_search')
  expect(result).not.toContain('compiled module-250.ts')
  expect(JSON.stringify(request?.messages[0])).toContain('context-mode keeps large output out of the conversation')
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
