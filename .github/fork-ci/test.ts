/**
 * Run the test files listed in a file and check that every one of them ran.
 *
 * Usage: `bun test.ts <bun|node|full> <list> <reports>`, from the repository root. A file that does not pass
 * on Bun runs again on Node, the runtime the product ships on, and the result on Node decides. The `reports`
 * directory receives the seconds per file that `record.ts` reads.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { managed, type Lane } from './plan.ts'

const [lane, input, reports] = Bun.argv.slice(2) as [Lane, string, string]
/** A test that never yields blocks its Bun worker for good, so the whole run has a limit. */
const BUN_LIMIT_MS = 5 * 60_000
/** Hides the systemd user manager, so commands start directly. */
const DIRECT = { XDG_RUNTIME_DIR: undefined, DBUS_SESSION_BUS_ADDRESS: undefined }

type Environment = Record<string, string | undefined>

async function run(command: string[], env: Environment, timeout?: number): Promise<number> {
  // Without CI, both runners write missing snapshots instead of failing.
  return await Bun.spawn(command, { env: { ...process.env, CI: 'true', ...env }, stdio: ['ignore', 'inherit', 'inherit'], timeout }).exited
}

/** @returns the files that did not pass on Bun, including those without a result. */
async function runOnBun(files: string[]): Promise<string[]> {
  const list = resolve(reports, 'bun.txt')
  const junit = resolve(reports, 'bun.xml')
  writeFileSync(list, files.map(file => `./${file}`).join('\n'))
  const code = await run([process.execPath, `-c=${import.meta.dirname}/bunfig.toml`, 'test', '--parallel', `--files-from=${list}`, '--reporter=junit', `--reporter-outfile=${junit}`], DIRECT, BUN_LIMIT_MS)
  const seconds: Record<string, number> = {}
  const suites = existsSync(junit) ? readFileSync(junit, 'utf8').matchAll(/^ {2}<testsuite [^>]*\bfile="([^"]+)" tests="(\d+)"[^>]* failures="(\d+)"[^>]* time="([\d.]+)"/gm) : []
  for (const [, file, tests, failures, time] of suites) {
    if (tests !== '0' && failures === '0') seconds[file!.replace(/^\.\//, '')] = Number(time)
  }
  writeFileSync(resolve(reports, 'bun.json'), JSON.stringify(seconds))
  const rest = files.filter(file => !Object.hasOwn(seconds, file))
  if (code !== 0 && rest.length === 0) throw new Error(`bun test exited with ${code}, but its report names no failed file`)
  return rest
}

/** @returns whether every file ran and passed on Node. */
async function runOnNode(files: string[], name: string, env: Environment): Promise<boolean> {
  if (files.length === 0) return true
  const report = resolve(reports, `node-${name}.json`)
  // Tests that start pnpm themselves read the environment that `pnpm exec` provides.
  const code = await run(
    ['pnpm', 'exec', 'vitest', 'run', '--reporter=default', `--reporter=${import.meta.dirname}/node-reporter.ts`, ...files],
    { FORK_CI_REPORT: report, ...env },
  )
  if (!existsSync(report)) return false
  const seconds = JSON.parse(readFileSync(report, 'utf8')) as Record<string, number>
  const missing = files.filter(file => !Object.hasOwn(seconds, file))
  if (missing.length > 0) console.error(`::error::${missing.length} planned test files did not run: ${missing.join(', ')}`)
  return code === 0 && missing.length === 0
}

mkdirSync(reports, { recursive: true })
const files = readFileSync(input, 'utf8').split('\n').filter(Boolean)
const rest = lane === 'bun' ? await runOnBun(files) : files
// The user manager makes commands several times slower, so the full run has the time limit of the upstream lanes.
const limit: Environment = lane === 'full' ? { DSH_COVERAGE_TEST_TIMEOUT_MS: '90000' } : {}
const passed = [
  await runOnNode(rest.filter(file => !managed(file, lane)), 'direct', { ...DIRECT, ...limit }),
  await runOnNode(rest.filter(file => managed(file, lane)), 'managed', limit),
]
if (passed.includes(false)) process.exit(1)
if (lane === 'bun' && rest.length > 0) {
  console.log(`::warning::${rest.length} test files pass on Node but not on Bun. Add them to "node" in .github/fork-ci/times.json: ${rest.join(', ')}`)
}
