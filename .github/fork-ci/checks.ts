/**
 * Run the repository's small static checks and the tests of the fork's own scripts, then list every failure.
 *
 * Usage: `bun checks.ts <shard>/<shards>`, from the repository root. A command starts as soon as a CPU is free.
 */

import { availableParallelism } from 'node:os'

/** Package scripts from the `ci-static` gates of `scripts/run-gates.ts` that pass on the fork. */
const SCRIPTS = [
  'verify-runtime-closure', 'verify-official-bundle-catalog', 'verify-provider-data', 'verify-dsh-package-licenses', 'verify-default-product-isolation',
  'verify-package-meta', 'verify-cordis-config', 'verify-installer-locales', 'verify-client-ui-i18n', 'verify-package-dependencies', 'verify-no-bare-dispatcher',
  'verify-client-route-resolution', 'verify-typescript-compiler', 'verify-client-packages', 'verify-exec-host-functions', 'verify-plugin-record-callers',
  'verify-empty-catch', 'verify-css-selectors', 'verify-theme-attributes', 'verify-no-top-level-await', 'verify-cordis-service-keys', 'verify-cli-help',
  'verify-doc-graphs', 'verify-cordis-inspect-catalog', 'verify-cordis-catalog', 'verify-client-catalog', 'verify-tool-catalog', 'verify-config-catalog',
  'verify-persistence-catalog', 'verify-persistence-changes', 'verify-persistence-releases', 'verify-session-format-catalog',
  'verify-plugin-packages', 'verify-tsconfig-paths', 'verify-sdk-preset-patches', 'verify-translation-pairing', 'verify-md-wrap',
  'verify-mermaid', 'verify-concrete-terms', 'verify-doc-refs', 'verify-doc-budgets', 'verify-repository-references',
  'verify-public-repository-links', 'verify-subsystem-pages', 'verify-package-paths', 'verify-config-source-ownership',
  'verify-upgrade-guides', 'verify-agent-note-classification', 'verify-agent-note-format', 'verify-archived-agent-notes',
  'verify-skill-invocation-metadata', 'verify-translation-prompt',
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
