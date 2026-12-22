/** Interactive answers in the shipped headless Loader composition: each generator registers only its own model input. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/answer-ui.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

it.each([
  ['agent', { section: true, tool: false }],
  ['local', { section: false, tool: true }],
] as const)('gives the model the %s input', async (generator, expected) => {
  let request: { tools: string[]; messages: unknown[] } | undefined
  const { stderr } = await runLoaderSmoke({
    label: `answer-ui ${generator} smoke`,
    tempDirPrefix: 'answer-ui-e2e-',
    binScript: driver,
    libBinScript: driver,
    configPath,
    tsconfigPath: repoTsconfig,
    env: { ANSWER_UI_GENERATOR: generator },
    inspect: async (cwd) => {
      request = JSON.parse(await readFile(join(cwd, 'request.json'), 'utf8')) as typeof request
    },
  })
  expect(stderr).not.toContain('UNHANDLED')
  expect({
    section: JSON.stringify(request?.messages[0]).includes('## Interactive answers'),
    tool: request?.tools.includes('render_ui'),
  }).toEqual(expected)
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
