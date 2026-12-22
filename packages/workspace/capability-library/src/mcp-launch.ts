/**
 * Works out the command that starts a package the MCP registry lists. Publishers describe a command in several ways,
 * so options of the runner are told apart from arguments of the program, and a package whose executable has another
 * name is started by that name. A package whose command cannot be worked out is refused rather than guessed.
 *
 * Ported from magpie's `internal/library/market_launch.go` (MIT, Copyright (c) 2026 yetone).
 * @module @deepseek-ai/dsh-capability-library/src/mcp-launch
 */

import { z } from 'zod'
import type { McpCatalogInput } from './types.ts'

const variable = z.object({
  name: z.string(), value: z.string().optional(), description: z.string().optional(),
  isRequired: z.boolean().optional(), isSecret: z.boolean().optional(),
})
const argument = z.object({
  type: z.string().optional(), name: z.string().optional(), value: z.string().optional(), default: z.string().optional(),
  valueHint: z.string().optional(), description: z.string().optional(), isRequired: z.boolean().optional(),
})
type Argument = z.infer<typeof argument>

/** One variable of a registry package, or one header of a registry endpoint. */
export type RegistryVariable = z.infer<typeof variable>

/** One package of a registry server. */
export const registryPackage = z.object({
  registryType: z.string(),
  identifier: z.string().min(1),
  transport: z.object({ type: z.string().optional() }).optional(),
  environmentVariables: z.array(variable).optional(),
  runtimeArguments: z.array(argument).optional(),
  packageArguments: z.array(argument).optional(),
  /** Executables the package installs; only the shipped snapshot knows them. */
  bins: z.array(z.string()).optional(),
})
/** One remote endpoint of a registry server. */
export const registryRemote = z.object({ type: z.string(), url: z.string(), headers: z.array(variable).optional() })

/** A command with the values the user still has to give. */
export interface LaunchLine {
  readonly command: string
  readonly args: readonly string[]
  readonly inputs: readonly McpCatalogInput[]
}

/** Matches a placeholder such as `{api_key}` in a registry value. */
export const PLACEHOLDER = /\{[^{}]*\}/

/** Runner options, and whether each takes a value. */
const UVX_OPTIONS: ReadonlyMap<string, boolean> = new Map([
  ...['--from', '--with', '-w', '--with-editable', '--with-requirements', '-p', '--python', '--prerelease', '--index', '--index-url', '-i',
    '--extra-index-url', '--default-index', '--resolution', '--constraints', '-c', '--overrides'].map(name => [name, true] as const),
  ...['--isolated', '--refresh', '--offline', '-q', '--quiet', '-n', '--no-cache', '--no-config'].map(name => [name, false] as const),
])
const NPX_OPTIONS: ReadonlyMap<string, boolean> = new Map([['-p', true], ['--package', true], ['-y', false], ['--yes', false]])

/** The words one described argument contributes, or that the user has to supply it. */
function tokens(arg: Argument): readonly string[] | 'missing' {
  const given = arg.value === undefined || arg.value === '' ? arg.default ?? '' : arg.value
  const value = PLACEHOLDER.test(given) ? '' : given
  if (value !== '') return arg.type === 'named' && arg.name !== undefined ? [arg.name, value] : [value]
  return arg.isRequired === true ? 'missing' : []
}

/**
 * Work out one package's command.
 * @param pack - the registry package.
 * @returns the command, or `undefined` when the description does not determine one the library can start.
 */
export function launchLine(pack: z.infer<typeof registryPackage>): LaunchLine | undefined {
  const container = pack.registryType === 'oci'
  const options: string[] = []
  const program: string[] = []
  const written: string[] = []
  for (const arg of pack.runtimeArguments ?? []) {
    const words = tokens(arg)
    if (words === 'missing') return undefined
    if (container) {
      if (words.length > 0 && !containerOptionSafe(words)) {
        if (arg.isRequired === true) return undefined
        continue
      }
      options.push(...words)
    } else {
      const known = pack.registryType === 'pypi' ? UVX_OPTIONS : NPX_OPTIONS
      ;(known.has(words[0] ?? '') ? options : program).push(...words)
    }
    written.push(...words)
  }
  const own: string[] = []
  const inputs: McpCatalogInput[] = []
  for (const [at, arg] of (pack.packageArguments ?? []).entries()) {
    const words = tokens(arg)
    if (words !== 'missing') own.push(...words)
    else if (arg.type === 'named') return undefined
    else {
      inputs.push({
        key: `arg${String(at)}`, where: 'arg', secret: false, required: true,
        label: arg.valueHint ?? arg.name ?? `Argument ${String(at + 1)}`,
        ...arg.description === undefined ? {} : { description: arg.description },
      })
    }
  }
  const words: RuntimeWords = { written, options, program }
  let line: Line | undefined
  if (pack.registryType === 'npm') line = npxLine(pack, words, own)
  else if (pack.registryType === 'pypi') line = uvxLine(pack, words, own)
  else if (container) line = dockerLine(pack, options, own)
  return line === undefined ? undefined : { ...line, inputs }
}

type Package = z.infer<typeof registryPackage>
type Line = Pick<LaunchLine, 'command' | 'args'>

/** Words of the runtime arguments: all as written, and split into the runner's options and the program's arguments. */
interface RuntimeWords {
  readonly written: readonly string[]
  readonly options: readonly string[]
  readonly program: readonly string[]
}

/** `npx -y [--package <package>] <executable> …`, naming the package when its executable is called something else. */
function npxLine(pack: Package, { written, options, program }: RuntimeWords, own: readonly string[]): Line | undefined {
  const line = written.includes(pack.identifier) ? [...written, ...own] : [...options, pack.identifier, ...program, ...own]
  let named = ''
  let at = 0
  for (; at < line.length; at++) {
    const word = line[at] ?? ''
    if ((word === '-p' || word === '--package') && line[at + 1] !== undefined) named = line[++at] ?? ''
    else if (word.startsWith('--package=')) named = word.slice('--package='.length)
    else if (word !== '-y' && word !== '--yes') break
  }
  let executable = line[at]
  if (executable === undefined) return undefined
  const rest = line.slice(at + 1)
  if (named === '' && executable === pack.identifier && pack.bins !== undefined && !pack.bins.includes(lastPart(pack.identifier)) && pack.bins.length !== 1) {
    const bin = pickBin(pack.bins, pack.identifier)
    if (bin === undefined) return undefined
    named = pack.identifier
    executable = bin
  }
  if (named === '') return { command: 'npx', args: ['-y', executable, ...rest] }
  if (executable === lastPart(named)) return { command: 'npx', args: ['-y', named, ...rest] }
  return { command: 'npx', args: ['-y', '--package', named, executable, ...rest] }
}

/** `uvx [options] [--from <package>] <executable> …`. */
function uvxLine(pack: Package, { written, options, program }: RuntimeWords, own: readonly string[]): Line | undefined {
  const module = written[written.indexOf('-m') + 1]
  if (written.includes('-m') && module !== undefined) return { command: 'uvx', args: ['--from', pack.identifier, 'python', '-m', module, ...own] }
  // Some publishers put an option of uvx among the program's arguments.
  const lead = own[0] === '--with' ? own.slice(0, 2) : []
  const head = [...options, ...lead]
  const tail = own.slice(lead.length)
  const from = head.includes('--from')
  const named = tail[0] === '--from' || (from && program.length > 0) || program.includes(pack.identifier)
  const line = [...head, ...named ? [] : [pack.identifier], ...program, ...tail]
  const kept: string[] = []
  let spec = ''
  let at = 0
  for (; at < line.length; at++) {
    const word = line[at] ?? ''
    const valued = UVX_OPTIONS.get(word)
    if (valued === undefined) break
    const value = valued ? line[at + 1] : undefined
    if (value === undefined) kept.push(word)
    else {
      at++
      if (word === '--from') spec = value
      else kept.push(word, value)
    }
  }
  let executable = line[at]
  if (executable === undefined) return undefined
  if (pack.bins !== undefined && !pack.bins.includes(executable)) {
    const bin = pickBin(pack.bins, pack.identifier)
    if (bin === undefined) return undefined
    if (spec === '') spec = executable
    executable = bin
  }
  if (spec !== '' && spec !== executable) kept.push('--from', spec)
  return { command: 'uvx', args: [...kept, executable, ...line.slice(at + 1)] }
}

function dockerLine(pack: Package, options: readonly string[], own: readonly string[]): Line {
  const variables = (pack.environmentVariables ?? []).filter(row => row.isRequired === true || row.isSecret === true).flatMap(row => ['-e', row.name])
  const extra = options.filter(word => !['-i', '--rm', '--interactive'].includes(word))
  return { command: 'docker', args: ['run', '-i', '--rm', ...variables, ...extra, pack.identifier, ...own] }
}

/** Whether a container option neither reaches this computer's files nor widens the container's rights. */
function containerOptionSafe(words: readonly string[]): boolean {
  const [name = '', value] = words.length === 2 ? words : (words[0] ?? '').split('=', 2)
  if (value === undefined) return ['-i', '--rm', '--interactive', '--init', '--read-only'].includes(name)
  if (['--memory', '-m', '--cpus', '--pids-limit', '--name', '--platform', '--pull'].includes(name)) return true
  if (['--network', '--net'].includes(name)) return value === 'none' || value === 'bridge'
  return ['-v', '--volume'].includes(name) && /^[A-Za-z0-9][\w.-]*:\/[^:\\]*(?::ro|:rw)?$/.test(value)
}

/** The executable that is the MCP server among several. */
function pickBin(bins: readonly string[], identifier: string): string | undefined {
  if (bins.length === 1) return bins[0]
  const scope = /^@([^/]+)\//.exec(identifier)?.[1]
  const rules: ((bin: string) => boolean)[] = [bin => /[-_]mcp$|-mcp-server$/.test(bin), bin => /mcp/i.test(bin), bin => bin === scope]
  for (const rule of rules) {
    const matching = bins.filter(rule)
    if (matching.length === 1) return matching[0]
  }
  return undefined
}

function lastPart(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1)
}
