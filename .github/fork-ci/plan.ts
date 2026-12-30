/**
 * Choose the unit test files that a change can reach, and split them into shards by recorded time.
 *
 * Usage: `bun plan.ts <bun|node> <shard>/<shards> <output> <base>`, or `full` in place of the runtime to
 * plan every test file. It writes the shard's files to `output`, one per line, and adds `count=<n>` to
 * `$GITHUB_OUTPUT`. All shards of one run compute the same plan, so no job waits for another one.
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { sourcePaths, type Paths } from './source-paths.ts'

/** Runtime of the selected files, or the full regression on Node. */
export type Lane = 'bun' | 'node' | 'full'

/** Contents of `times.json`, written by `record.ts`. */
export interface Times {
  /** Test files that depend on Node behavior that Bun does not provide, besides those of `managed`. */
  node: string[]
  /** Seconds one file takes on Bun and on Node. Files under one second on both are left out. */
  seconds: Record<string, [bun: number, node: number]>
}

interface PathConfig { compilerOptions: { paths: Paths } & Record<string, unknown> }

const root = resolve(import.meta.dirname, '../..')
const TEST = /^(?:(?:packages\/[^/]+|vendor(?:\/im)?|apps)\/[^/]+\/tests\/.*\.spec\.tsx?|scripts\/.*\.spec\.ts|website\/tests\/.*\.spec\.ts)$/
/** Inputs that can change the result of every test. */
const EVERYTHING = /^(?:pnpm-workspace\.yaml|vitest\.(?:config|shared)\.ts|scripts\/(?:test-[^/]*|vitest-source-remote|coverage-[^/]*|parallelism)\.ts|(?:patches|native\/system|\.github\/fork-ci)\/.*|\.github\/workflows\/fork-ci\.yml)$/
const CODE = /\.[cm]?[jt]sx?$/
const YAML = /(?<!\.i18n)\.ya?ml$/
/** Seconds of tests that justify starting one more shard. */
const SHARD_SECONDS = 60
const UNLISTED_SECONDS = 0.4

function git(...args: string[]): string {
  const { success, stdout, stderr } = Bun.spawnSync(['git', '-c', 'core.quotePath=false', ...args], { cwd: root })
  if (!success) throw new Error(`git ${args.join(' ')} failed: ${stderr.toString()}`)
  return stdout.toString()
}
const list = (...args: string[]): string[] => git(...args).split('\0').filter(Boolean)
const read = (file: string): string => readFileSync(resolve(root, file), 'utf8')
const packageOf = (file: string): string | undefined => /^(?:packages\/[^/]+|vendor\/im|vendor|apps)\/[^/]+(?=\/)/.exec(file)?.[0]

/** Packages whose tests start hundreds of Git commands and check nothing about how a command is contained. */
const GIT_TESTS = /^packages\/(?:experimental\/(?:client-ui-forge|client-ui-worktree|worktree)|deliverables\/workspace-changes)\//

/**
 * Whether the commands of a test file start through the systemd user manager, which makes each one several
 * times slower. A pull request needs that only for the tests of the containment itself. The full run needs
 * it for every file except those of `GIT_TESTS`, which take minutes that way.
 */
export const managed = (file: string, lane: Lane): boolean => lane === 'full' ? !GIT_TESTS.test(file) : file.startsWith('packages/subprocess/')

/** @returns every unit test file, as `vitest.config.ts` includes them on Linux. */
export function testFiles(): string[] {
  return list('ls-files', '-z').filter(file => TEST.test(file))
}

/**
 * Map each file or directory to the files that import it or name it in a string literal.
 * Directory nodes end in `/`; product sources do not count as readers of a directory they name.
 */
async function importGraph(files: ReadonlySet<string>, paths: Paths): Promise<Map<string, Set<string>>> {
  const directories = new Set<string>()
  const configs = Map.groupBy([...files].filter(file => YAML.test(file) && !file.includes('/tests/')), packageOf)
  for (const file of files) for (let at = dirname(file); at !== '.' && !directories.has(at); at = dirname(at)) directories.add(at)

  const sourcePath = sourcePaths(paths, path => files.has(path))
  const top = [...new Set([...files].map(file => file.split('/')[0]!))].map(RegExp.escape).join('|')
  const literal = new RegExp(`['"\`]((?:\\.{1,2}/|@deepseek-ai/|(?:${top})(?=[/'"\`]))[^'"\`\\n$*{ ]*)`, 'g')

  const targets = (specifier: string, from: string): string[] => {
    if (specifier.startsWith('@deepseek-ai/')) {
      const entry = sourcePath(specifier) ?? sourcePath(specifier.split('/', 2).join('/'))
      return entry === undefined ? [] : [entry, ...configs.get(packageOf(entry)) ?? []]
    }
    return (specifier.startsWith('.') ? [dirname(from)] : ['.', dirname(from)]).flatMap((base) => {
      const path = relative(root, resolve(root, base, specifier.replace(/[?#].*$/, '')))
      if (path === '' || path.startsWith('..')) return []
      if (files.has(path)) return [path]
      if (directories.has(path)) return [`${path}/`, `${path}/index.ts`, `${path}/index.tsx`]
      return [`${path}.ts`, `${path}.tsx`].filter(file => files.has(file))
    })
  }

  const importers = new Map<string, Set<string>>()
  const transpilers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) }
  await Promise.all([...files].map(async (file) => {
    if (!CODE.test(file) && !YAML.test(file) || /^(?:docs|\.agents)\//.test(file)) return
    const source = Bun.file(resolve(root, file))
    if (!await source.exists()) return
    const text = await source.text()
    const specifiers = new Set<string>()
    if (CODE.test(file)) {
      const transpiler = transpilers[file.endsWith('x') ? 'tsx' : 'ts']
      let imports: { path: string }[] = []
      let code = text
      try {
        ({ imports, code } = { imports: transpiler.scanImports(text), code: transpiler.transformSync(text) })
      } catch (_syntaxError) { /* A fixture with a deliberate syntax error still contributes the literals of its text. */ }
      for (const { path } of imports) specifiers.add(path)
      const product = file.includes('/src/')
      for (const [, path] of code.matchAll(literal)) {
        if (!product || !directories.has(path!.replace(/^\.\/|\/$/g, ''))) specifiers.add(path!)
      }
    } else for (const [name] of text.matchAll(/@deepseek-ai\/[\w./-]+/g)) specifiers.add(name)
    for (const specifier of specifiers) {
      if (!/[^./]/.test(specifier)) continue
      for (const target of targets(specifier, file)) importers.getOrInsertComputed(target, () => new Set()).add(file)
    }
  }))
  return importers
}

/** Names of the top-level entries whose values differ. */
function differing(before: object, after: object): string[] {
  const old = new Map(Object.entries(before))
  const now = new Map(Object.entries(after))
  return [...new Set([...old.keys(), ...now.keys()])].filter(key => !Bun.deepEquals(old.get(key), now.get(key)))
}

/**
 * Replace a change to a shared configuration file with the files it affects.
 * @returns the affected files, or undefined when the change can affect every test.
 */
function narrow(file: string, base: string): string[] | undefined {
  const parse: Record<string, (text: string) => object> = {
    'package.json': JSON.parse, 'tsconfig.base.json': Bun.JSONC.parse as (text: string) => object, 'pnpm-lock.yaml': Bun.YAML.parse as (text: string) => object,
  }
  if (!Object.hasOwn(parse, file)) return [file]
  const before = parse[file]!(git('show', `${base}:${file}`))
  const after = parse[file]!(read(file))
  const keys = differing(before, after)
  if (file === 'package.json') return keys.every(key => key === 'scripts') ? [file] : undefined
  if (file === 'pnpm-lock.yaml') {
    if (keys.some(key => key !== 'importers')) return undefined
    const { importers: old } = before as { importers: object }
    const { importers: now } = after as { importers: object }
    const changed = differing(old, now)
    return changed.includes('.') ? undefined : [file, ...changed.map(home => `${home}/package.json`)]
  }
  const { compilerOptions: { paths: old, ...oldOptions } } = before as PathConfig
  const { compilerOptions: { paths: now, ...nowOptions } } = after as PathConfig
  if (keys.some(key => key !== 'compilerOptions') || differing(oldOptions, nowOptions).length > 0) return undefined
  return [file, ...differing(old, now).flatMap(key => [...old[key] ?? [], ...now[key] ?? []]).map(path => path.slice(2))]
}

/**
 * List the test files that a change can reach: tests in a changed package, and tests that depend on a
 * changed file through imports, package names, paths in string literals, or a directory they read.
 * @param base - commit the working tree is compared with.
 * @param changed - changed files; read from Git when omitted.
 */
export async function reachedTests(base: string, changed?: string[]): Promise<string[]> {
  const all = testFiles()
  changed ??= list('diff', '-z', '--name-only', '--no-renames', base, 'HEAD')
  const narrowed = changed.map(file => EVERYTHING.test(file) ? undefined : narrow(file, base))
  if (narrowed.includes(undefined)) return all
  const starts = narrowed.flatMap(files => files!)
  const files = new Set([...list('ls-files', '-z'), ...starts])
  const { compilerOptions: { paths } } = Bun.JSONC.parse(read('tsconfig.base.json')) as PathConfig
  const importers = await importGraph(files, paths)

  const reached = new Set<string>()
  const queue: string[] = []
  const visit = (node: string): void => {
    if (reached.has(node)) return
    reached.add(node)
    queue.push(node)
  }
  const homes = new Set<string>()
  for (const file of starts) {
    // Nothing is known about the readers of such a file, such as a new tool's configuration.
    if (!file.includes('/') && !file.endsWith('.md') && !importers.has(file)) return all
    visit(file)
    for (let at = dirname(file); at !== '.'; at = dirname(at)) visit(`${at}/`)
    const home = packageOf(file)
    if (home === undefined || /\.(?:md|i18n\.yaml)$/.test(file)) continue
    homes.add(home)
    if (file === `${home}/package.json`) for (const sibling of files) if (sibling.startsWith(`${home}/`)) visit(sibling)
  }
  for (let node = queue.pop(); node !== undefined; node = queue.pop()) for (const importer of importers.get(node) ?? []) visit(importer)
  return all.filter(file => reached.has(file) || homes.has(packageOf(file) ?? ''))
}

/**
 * Fill shards with the slowest files first, each into the shard with the least time so far. A small plan
 * uses fewer shards, so the others finish without installing anything.
 */
export function shard(files: string[], shards: number, seconds: (file: string) => number): string[][] {
  const order = files.toSorted((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1))
  const total = order.reduce((sum, file) => sum + seconds(file), 0)
  const used = Array.from({ length: Math.min(shards, Math.ceil(total / SHARD_SECONDS)) }, () => ({ files: [] as string[], seconds: 0 }))
  for (const file of order) {
    const least = used.reduce((a, b) => b.seconds < a.seconds ? b : a)
    least.files.push(file)
    least.seconds += seconds(file)
  }
  return Array.from({ length: shards }, (_, index) => used[index]?.files ?? [])
}

if (import.meta.main) {
  const [lane, part, output, base] = Bun.argv.slice(2) as [Lane, string, string, string]
  const [index, count] = part.split('/').map(Number) as [number, number]
  const times = await Bun.file(resolve(import.meta.dirname, 'times.json')).json() as Times
  const node = new Set(times.node)
  const seconds = (file: string): number => {
    const [bun, node] = times.seconds[file] ?? [0, 0]
    return (lane === 'bun' ? bun || node : node || bun) || UNLISTED_SECONDS
  }
  const files = lane === 'full' ? testFiles() : (await reachedTests(base)).filter(file => (node.has(file) || managed(file, lane)) === (lane === 'node'))
  const mine = shard(files, count, seconds)[index - 1]!
  writeFileSync(output, mine.join('\n'))
  console.log(`${files.length} test files in the ${lane} lane; shard ${part} runs ${mine.length} of them, about ${Math.round(mine.reduce((sum, file) => sum + seconds(file), 0))} s of test time`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `count=${mine.length}\n`)
}
