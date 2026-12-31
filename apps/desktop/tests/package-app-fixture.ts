/** 最小 Desktop 应用归档，用于核对包内 Host 声明和更新清单。 */
import type { WriteStream } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import { writeHandoffFormats } from '../scripts/handoff-metadata.ts'

const require = createRequire(import.meta.url)
const { createPackageWithOptions } = createRequire(require.resolve('app-builder-lib/package.json'))('@electron/asar') as {
  createPackageWithOptions: (source: string, destination: string, options: object) => Promise<WriteStream>
}

/** 省略 host 时，包内是早于交接协议的 Host。 */
export interface PackagedHost { readonly version?: string; readonly host?: string; readonly record?: string | null }

/**
 * @param root - 测试独占的临时目录。
 * @param resources - 已创建的 Electron 资源目录。
 * @param packaged - 测试用的应用版本、Host 导出和格式记录。
 * @param metadata - 写入应用清单的其他字段。
 * @returns 应用归档写入后完成。
 */
export async function writeAppArchive(
  root: string, resources: string, packaged: PackagedHost, metadata: object = {},
): Promise<void> {
  const { version = '1.2.3-alpha.1', host, record } = packaged
  const source = join(root, 'archive-source')
  const dsh = join(source, 'dsh')
  const cli = join(dsh, 'node_modules', '@deepseek-ai', 'dsh')
  await mkdir(join(cli, 'lib'), { recursive: true })
  await writeFile(join(source, 'package.json'), JSON.stringify({ version, ...metadata }))
  await writeFile(join(dsh, 'package.json'), '{}')
  await writeFile(join(cli, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', type: 'module',
    exports: host === undefined ? {} : { './host-handoff/formats': './lib/host-handoff-formats.js' } }))
  if (host !== undefined) {
    await writeFile(join(cli, 'lib', 'host-handoff-formats.js'), host)
    if (record === undefined) await writeHandoffFormats(dsh)
  }
  if (typeof record === 'string') await writeFile(join(dsh, 'handoff-formats.json'), record)
  await finished(await createPackageWithOptions(source, join(resources, 'app.asar'), {}))
  await rm(source, { recursive: true })
}
