/**
 * Names what an MCP server entry runs or reaches: one key that is equal for entries of the same server, and one line
 * for display with secrets masked.
 * @module @deepseek-ai/dsh-capability-library/src/mcp-endpoint
 */

import { basename } from 'node:path'

/** The fields that decide what a server runs or reaches. */
export interface McpEndpoint {
  readonly transport: 'stdio' | 'streamable-http'
  readonly command: string
  readonly args: readonly string[]
  readonly url: string
}

/** Runner programs, and the words between the program and the package it runs. */
const RUNNERS: Readonly<Record<string, readonly string[]>> = { npx: [], bunx: [], pnpx: [], uvx: [], pnpm: ['dlx'], npm: ['exec'], bun: ['x'], pipx: ['run'], uv: ['tool', 'run'] }
const PYTHON_RUNNERS: ReadonlySet<string> = new Set(['uvx', 'pipx', 'uv'])
/** Runner options that take a value, which is not the package. */
const VALUE_OPTIONS: ReadonlySet<string> = new Set(['--python', '-p', '--with', '--index-url', '--default-index', '--registry', '--call', '-c'])
/** Runner options whose value is the package. */
const PACKAGE_OPTIONS: ReadonlySet<string> = new Set(['--from', '--package', '--spec'])
/** `docker run` options that stand alone. */
const DOCKER_FLAGS: ReadonlySet<string> = new Set(['-i', '-t', '-it', '-d', '--rm', '--init', '--interactive', '--tty', '--privileged', '--read-only', '-P'])

/** A key or an argument name whose value is a secret. */
const SECRET_NAME = /key|token|secret|passw|auth|credential|cookie/i
/** A value that looks like a secret whatever its name is. */
const SECRET_VALUE = /^(?:sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abp]|AIza|ya29|ntn|secret)[-_][\w-]{8,}$|^[\w-]{40,}$/

/**
 * Tell whether a variable, header, or option holds a secret.
 * @param name - its name.
 * @param value - its value.
 * @returns whether to store and show it as a secret.
 */
export function secretLike(name: string, value: string): boolean {
  return value !== '' && !/^(?:true|false|\d{1,6})$/i.test(value) && (SECRET_NAME.test(name) || SECRET_VALUE.test(value))
}

/**
 * Key a server by the package, image, or endpoint behind it, without versions.
 * @param server - the transport fields.
 * @returns equal text for entries that start or reach the same server.
 */
export function serverKey(server: McpEndpoint): string {
  if (server.transport === 'streamable-http') {
    if (!URL.canParse(server.url)) return `url:${server.url}`
    const { host, pathname } = new URL(server.url)
    return `url:${host.toLowerCase()}${pathname.replace(/\/+$/, '')}`
  }
  const command = basename(server.command).replace(/\.(?:cmd|exe)$/i, '')
  if (command === 'docker' || command === 'podman') {
    const image = dockerImage(server.args)
    if (image !== undefined) return `image:${image}`
  }
  const lead = RUNNERS[command]
  if (lead !== undefined && lead.every((word, at) => server.args[at] === word)) {
    const spec = runnerPackage(server.args.slice(lead.length))
    if (spec !== undefined) return PYTHON_RUNNERS.has(command) ? `pypi:${pythonPackage(spec)}` : `npm:${npmPackage(spec)}`
  }
  return `command:${[command, ...server.args].join(' ')}`
}

/**
 * Describe a server in one line.
 * @param server - the transport fields.
 * @returns the command line or URL, with secret-looking values replaced by `•••`.
 */
export function endpointLine(server: McpEndpoint): string {
  if (server.transport === 'streamable-http') {
    if (!URL.canParse(server.url)) return server.url
    const url = new URL(server.url)
    url.password = ''
    url.username = ''
    for (const [name, value] of [...url.searchParams]) if (secretLike(name, value)) url.searchParams.set(name, '•••')
    return url.href.replaceAll('%E2%80%A2', '•')
  }
  return [server.command, ...server.args.map((arg, at) => maskedArgument(arg, server.args[at - 1] ?? ''))].join(' ')
}

/**
 * Name a server after what it runs or reaches, for an entry that has no name.
 * @param server - the transport fields.
 * @returns the last word of its package, image, or program, or the host without its common parts.
 */
export function endpointName(server: McpEndpoint): string {
  if (server.transport === 'streamable-http') {
    const host = URL.canParse(server.url) ? new URL(server.url).hostname : ''
    return host.split('.').filter(part => !['mcp', 'api', 'www'].includes(part))[0] ?? ''
  }
  const [kind = '', identity = ''] = serverKey(server).split(/:(.*)/s)
  const word = kind === 'command' ? basename(server.command) : identity.split('/').at(-1) ?? ''
  return word.replace(/^(?:mcp-server|server|mcp)-|-(?:mcp-server|server|mcp)$/g, '')
}

function maskedArgument(arg: string, before: string): string {
  const assignment = /^(--?[\w-]+|[A-Z][A-Z0-9_]+)=(.*)$/s.exec(arg)
  if (assignment !== null) return secretLike(assignment[1] ?? '', assignment[2] ?? '') ? `${assignment[1] ?? ''}=•••` : arg
  if (!arg.startsWith('-') && before.startsWith('--') && secretLike(before, arg)) return '•••'
  return !arg.startsWith('-') && secretLike('', arg) && !/[/@.:]/.test(arg) ? '•••' : arg
}

function runnerPackage(args: readonly string[]): string | undefined {
  let found: string | undefined
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] ?? ''
    const [option = '', inline] = arg.split('=', 2)
    if (PACKAGE_OPTIONS.has(option)) return inline ?? args[at + 1]
    if (VALUE_OPTIONS.has(arg)) at++
    else if (!arg.startsWith('-')) {
      found = arg
      break
    }
  }
  return found
}

function npmPackage(spec: string): string {
  const at = spec.indexOf('@', 1)
  return (at === -1 ? spec : spec.slice(0, at)).toLowerCase()
}

function pythonPackage(spec: string): string {
  return (/^[\w.-]+/.exec(spec)?.[0] ?? spec).toLowerCase().replace(/[-_.]+/g, '-')
}

/** The image of `docker run …`, without its tag or digest. */
function dockerImage(args: readonly string[]): string | undefined {
  if (args[0] !== 'run') return undefined
  for (let at = 1; at < args.length; at++) {
    const arg = args[at] ?? ''
    if (!arg.startsWith('-')) return arg.replace(/@sha256:.*$/, '').replace(/:[^/:]*$/, '').toLowerCase()
    if (!DOCKER_FLAGS.has(arg) && !arg.includes('=')) at++
  }
  return undefined
}
