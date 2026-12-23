/**
 * Lint one part of the repository with `bun lint` and the rules of `.oxlintrc.json`.
 *
 * Usage: `bun lint.ts <plugins|types> <shard>/<shards>`, from the repository root. `plugins` runs the rules
 * that need a JavaScript plugin, and `types` runs every other rule, including the type-aware ones. Together
 * the shards of both parts apply every rule to every file. Generated Typert declarations must exist.
 */

import { rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

interface Override { files: string[]; jsPlugins?: string[]; rules?: Record<string, unknown> }
interface Config { options: Record<string, unknown>; overrides: Override[] }

const root = resolve(import.meta.dirname, '../..')
const [part, shard] = Bun.argv.slice(2) as ['plugins' | 'types', string]
const [index, count] = shard.split('/').map(Number) as [number, number]
const config = Bun.JSONC.parse(await Bun.file(resolve(root, '.oxlintrc.json')).text()) as Config
/** Bun reports assertions that the pinned Oxlint accepts, also in unchanged upstream files, so these stay warnings. */
const STRICTER_IN_BUN = 'typescript/no-unnecessary-type-assertion'
const fromPlugin = (rule: string): boolean => /^(?:sonarjs|@stylistic)\//.test(rule)

const overrides = config.overrides.flatMap((override) => {
  const { jsPlugins, rules, ...rest } = override
  const kept = Object.entries(rules ?? {})
    .filter(([rule]) => fromPlugin(rule) === (part === 'plugins'))
    .map(([rule, setting]) => [rule, rule === STRICTER_IN_BUN && setting === 'error' ? 'warn' : setting])
  if (kept.length === 0) return []
  return [{ ...rest, ...part === 'plugins' && jsPlugins && { jsPlugins }, rules: Object.fromEntries(kept) }]
})
const lint = (path: string, ...args: string[]): string[] => [process.execPath, 'lint', '--no-script', `--config=${path}`, ...args]

// Plugins and ignore patterns resolve from the directory of the configuration.
const path = resolve(root, `.oxlintrc.fork-ci-${part}-${index}.json`)
try {
  writeFileSync(path, JSON.stringify({
    ...config, overrides,
    // Each part sees the disable directives of the other part's rules as unused.
    options: { ...config.options, reportUnusedDisableDirectives: 'off', typeAware: part === 'types' },
  }))
  const listing = Bun.spawnSync(lint(path, '--list-files'), { cwd: root, stderr: 'inherit' })
  const files = listing.stdout.toString().split('\n').filter(Boolean).sort()
  if (!listing.success || files.length === 0) throw new Error('bun lint listed no files')
  // Neighbouring files share a TypeScript program, so a shard is one contiguous range.
  const mine = files.slice(Math.floor(files.length * (index - 1) / count), Math.floor(files.length * index / count))
  console.log(`${part} ${shard}: ${mine.length} of ${files.length} files`)
  process.exitCode = await Bun.spawn(lint(path, ...mine), { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] }).exited
} finally {
  rmSync(path)
}
