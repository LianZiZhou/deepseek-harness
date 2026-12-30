/** Give `bun test` the module resolution that `vitest.config.ts` configures: workspace packages load from source. */

import { plugin } from 'bun'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { sourcePaths, type Paths } from './source-paths.ts'

const root = resolve(import.meta.dirname, '../..')
const isFile = (path: string): boolean => statSync(resolve(root, path), { throwIfNoEntry: false })?.isFile() ?? false
const { compilerOptions: { paths } } = Bun.JSONC.parse(readFileSync(resolve(root, 'tsconfig.base.json'), 'utf8')) as { compilerOptions: { paths: Paths } }
const sourcePath = sourcePaths(paths, isFile)

function locate(specifier: string): string | undefined {
  const source = sourcePath(specifier)
  if (source !== undefined || !specifier.endsWith('/remote')) return source
  // Generated Remote modules exist only in build output, so packages keep a stand-in beside their tests.
  const home = sourcePath(specifier.slice(0, -'/remote'.length))?.split('/src/')[0]
  const stub = `${home}/tests/generated-remote-stub.ts`
  return home !== undefined && isFile(stub) ? stub : undefined
}

plugin({
  name: 'dsh-source-paths',
  setup(build) {
    build.onResolve({ filter: /^@deepseek-ai\// }, ({ path }) => {
      const found = locate(path)
      return found === undefined ? undefined : { path: resolve(root, found) }
    })
    build.onResolve({ filter: /^claude-code(?:\/testing)?$/ }, ({ path }) => ({
      path: resolve(root, 'packages/experimental/claude-code-mods/tests/support', `${path.replace('/', '-')}.ts`),
    }))
  },
})
