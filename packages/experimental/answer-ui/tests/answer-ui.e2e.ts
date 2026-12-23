/** Interactive answers in the shipped headless Loader composition: each generator's model input, and a subagent that writes. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/answer-ui.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

interface Request { readonly writer: boolean; readonly tools: readonly string[]; readonly messages: string }

it.each([
  ['auto', { section: true, format: true, choice: true, tool: true }],
  ['agent', { section: true, format: true, choice: false, tool: false }],
  ['subagent', { section: true, format: false, choice: false, tool: true }],
] as const)('gives the models the `%s` input', async (generator, expected) => {
  let requests: Request[] = []
  const { stderr } = await runLoaderSmoke({
    label: `answer-ui ${generator} smoke`,
    tempDirPrefix: 'answer-ui-e2e-',
    binScript: driver,
    libBinScript: driver,
    configPath,
    tsconfigPath: repoTsconfig,
    env: { ANSWER_UI_GENERATOR: generator },
    inspect: async (cwd) => {
      requests = (await readFile(join(cwd, 'requests.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Request)
    },
  })
  expect(stderr).not.toContain('UNHANDLED')
  const [first] = requests
  expect({
    section: first?.messages.includes('## Interactive answers'),
    format: first?.messages.includes('Write only JavaScript statements and JSX elements'),
    choice: first?.messages.includes('`render_ui` makes the same kind of interface'),
    tool: first?.tools.includes('render_ui'),
  }).toEqual(expected)
  // The writer has no tools, and its program reaches the main model only as the labels the user sees.
  expect(requests.filter(request => request.writer).map(request => request.tools)).toEqual(expected.tool ? [[]] : [])
  expect(requests.at(-1)?.messages.includes('It contains: Monthly payment.')).toBe(expected.tool)
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
