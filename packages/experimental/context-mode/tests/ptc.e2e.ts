/** 在无界面配置中验证程序调用的展示文本、结构化值与索引统计。 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const driver = fileURLToPath(new URL('./fixtures/driver.ts', import.meta.url))

it('indexes a large nested read without replacing the values available to run_code', async () => {
  const log = Array.from({ length: 300 }, (_, i) => i === 249
    ? 'apricotmarker stored payload'
    : `compiled module-${i}.ts in ${i % 17} ms`).join('\n')
  let captured: { result: unknown; workspaces: unknown } | undefined
  await runLoaderSmoke({
    label: 'context-mode PTC', tempDirPrefix: 'context-mode-ptc-',
    binScript: driver, libBinScript: driver,
    configPath: fileURLToPath(new URL('./fixtures/ptc.patch.yml', import.meta.url)),
    tsconfigPath: fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url)),
    prepare: async (cwd) => { await writeFile(join(cwd, 'build.log'), log) },
    inspect: async (cwd) => {
      captured = JSON.parse(await readFile(join(cwd, 'ptc.json'), 'utf8')) as typeof captured
    },
  })
  const result = JSON.stringify(captured?.result)
  expect(result).toContain('300:250:250:ready')
  expect(result).toContain('ctx_search')
  expect(result).not.toContain('compiled module-250.ts')
  expect(result).toContain('found indexed line')
  expect(captured?.workspaces).toMatchObject([{ calls: 4, replaced: 1 }])
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
