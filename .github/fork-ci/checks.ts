/**
 * Run the repository's small static checks and the tests of the fork's own scripts, then list every failure.
 *
 * Usage: `bun checks.ts <shard>/<shards>`, from the repository root. A command starts as soon as a CPU is free.
 */

import { availableParallelism } from 'node:os'

/**
 * Package scripts from the `ci-static` gates of `scripts/run-gates.ts` that pass on the fork. The slowest
 * come first, so every shard gets a share of them and starts with its longest command.
 */
const SCRIPTS = [
  'verify-doc-graphs', 'verify-client-packages', 'verify-plugin-record-callers', 'verify-persistence-catalog', 'verify-cordis-catalog',
  'verify-package-dependencies', 'verify-exec-host-functions', 'verify-persistence-changes', 'verify-md-wrap', 'verify-translation-pairing',
  'verify-cli-help', 'verify-cordis-service-keys', 'verify-mermaid', 'verify-empty-catch', 'verify-default-product-isolation',
  'verify-cordis-inspect-catalog', 'verify-client-catalog', 'verify-repository-references', 'verify-client-route-resolution',
  'verify-public-repository-links', 'verify-tool-catalog', 'verify-client-ui-i18n', 'verify-package-meta', 'verify-config-catalog',
  'verify-cordis-config', 'verify-persistence-releases', 'verify-no-top-level-await', 'verify-typescript-compiler', 'verify-plugin-packages',
  'verify-concrete-terms', 'verify-no-bare-dispatcher', 'verify-package-paths', 'verify-provider-data', 'verify-official-bundle-catalog',
  'verify-upgrade-guides', 'verify-doc-refs', 'verify-subsystem-pages', 'verify-css-selectors', 'verify-doc-budgets', 'verify-runtime-closure',
  'verify-archived-agent-notes', 'verify-theme-attributes', 'verify-dsh-package-licenses', 'verify-sdk-preset-patches',
  'verify-config-source-ownership', 'verify-agent-note-classification', 'verify-session-format-catalog', 'verify-tsconfig-paths',
  'verify-agent-note-format', 'verify-doc-ownership', 'verify-application-entrypoints', 'verify-package-readme-limitations',
  'verify-skill-invocation-metadata', 'verify-translation-prompt', 'verify-installer-locales',
]
const COMMANDS: Record<string, string[]> = {
  ...Object.fromEntries(SCRIPTS.map(name => [name, ['node', '--run', name]])),
  'whitespace': ['git', 'diff', '--check', 'HEAD^1', 'HEAD'],
  ...Object.fromEntries(['fork-ci-triage', 'fork-release', 'fork-sync'].map(name => [
    `${name} tests`, ['python3', '-B', '-m', 'unittest', 'discover', '-s', `.github/${name}`],
  ])),
  'fork-sync script tests': ['node', '--test', '.github/fork-sync/*.test.mjs'],
}

const [index, count] = Bun.argv[2]!.split('/').map(Number) as [number, number]
const waiting = Object.entries(COMMANDS).filter((_, at) => at % count === index - 1)
const failures: string[] = []
await Promise.all(Array.from({ length: availableParallelism() }, async () => {
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    const [name, command] = next
    const start = performance.now()
    const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' })
    const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited])
    const seconds = ((performance.now() - start) / 1000).toFixed(1)
    console.log(`${code === 0 ? 'pass' : 'FAIL'} ${name} (${seconds} s)`)
    if (code !== 0) failures.push(`::group::${name} failed with exit code ${code}\n${stdout}${stderr}\n::endgroup::\n::error::${name} failed`)
  }
}))
if (failures.length > 0) {
  console.log(failures.join('\n'))
  process.exitCode = 1
}
