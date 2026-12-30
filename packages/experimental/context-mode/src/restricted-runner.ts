/** 仅在本机受管进程内执行只读代码，授权只对本次调用生效。 */
import { existsSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { finished } from 'node:stream/promises'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { ProjectAccess } from './project-access.ts'

/** Host 完成项目审批后提供的本次执行范围及资源预算。 */
export interface RestrictedRunSpec {
  readonly language: string
  readonly code: string
  readonly cwd: string
  /** 每个进程启动前复核授权时的真实目录与文件身份。 */
  readonly roots: readonly Pick<ProjectAccess, 'root' | 'dev' | 'ino'>[]
  /** 完全拒读的真实目录，即使其父目录已获批。省略时不排除子树。 */
  readonly excludedRoots?: readonly string[]
  /** 相对 cwd 或绝对的输入文件。省略时不设置 CTX_FILE。 */
  readonly file?: string
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly graceMs: number
  /** 标准输出和标准错误共享的字节上限。 */
  readonly maxOutputBytes: number
}

/** 正常退出时的完整输出，包含非零退出码。 */
export interface RestrictedRunResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

const UNAVAILABLE = 'CONTEXT_MODE_RESTRICTED_UNAVAILABLE'
const FAILED = 'CONTEXT_MODE_RESTRICTED_FAILED'
const DENIED = 'CONTEXT_MODE_RESTRICTED_PATH'

async function paths({ roots, excludedRoots, cwd, file }: RestrictedRunSpec) {
  const denied = new HarnessError('Use a file and directory within the approved projects.', DENIED)
  const contains = (path: string) => {
    const match = (root: string) => path === root || path.startsWith(`${root}/`)
    return roots.some(grant => match(grant.root)) && !excludedRoots?.some(match)
  }
  if (!isAbsolute(cwd) || !contains(resolve(cwd))) throw denied
  for (const { root, dev, ino } of roots) {
    if (!isAbsolute(root) || root === '/' || await realpath(root) !== root) throw denied
    const current = await stat(root)
    if (!current.isDirectory() || current.dev !== dev || current.ino !== ino) throw denied
  }
  for (const root of excludedRoots ?? []) {
    if (!isAbsolute(root) || root === '/' || await realpath(root) !== root || !(await stat(root)).isDirectory()) throw denied
  }
  const directory = await realpath(cwd)
  if (!contains(directory) || !(await stat(directory)).isDirectory()) throw denied
  if (file === undefined) return { directory }
  const target = resolve(directory, file)
  if (!contains(target)) throw denied
  const input = await realpath(target)
  if (!contains(input) || !(await stat(input)).isFile()) throw denied
  return { directory, input }
}

/** Homebrew 的动态链接版本只需要 Node 实际加载的库，不开放整个安装目录。 */
function nodeLibraries(): string[] {
  const report = process.report.getReport()
  if (!('sharedObjects' in report) || !Array.isArray(report.sharedObjects)) return []
  return report.sharedObjects.filter((path): path is string =>
    typeof path === 'string' && /^\/(opt\/homebrew|usr\/local)\/Cellar\/.+\.dylib$/.test(path))
}

function interpreter({ language, code }: RestrictedRunSpec, parameter: (path: string) => string) {
  switch (language) {
    case 'shell':
      return { argv: ['/bin/bash', '--noprofile', '--norc', '-c', code], rules: [] }
    case 'javascript':
    case 'typescript': {
      if (process.versions.electron) throw new HarnessError('Restricted JavaScript requires a Node.js host.', UNAVAILABLE)
      const types = language === 'typescript' ? ['--input-type=module-typescript'] : []
      const libraries = nodeLibraries()
      const rules = [
        `(allow process-exec file-read* file-map-executable (literal ${parameter(process.execPath)}))`,
        '(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name "kern.ostype")',
        '  (sysctl-name "kern.osrelease") (sysctl-name "kern.hostname") (sysctl-name "kern.version"))',
      ]
      if (libraries.length > 0) {
        rules.push('(allow file-read-metadata (subpath "/opt/homebrew/opt") (subpath "/opt/homebrew/Cellar")',
          '  (subpath "/usr/local/opt") (subpath "/usr/local/Cellar"))')
        for (const path of libraries) rules.push(`(allow file-read* file-map-executable (literal ${parameter(path)}))`)
      }
      return { argv: [process.execPath, '--openssl-config=/dev/null', ...types, '-e', code], rules }
    }
    case 'python': {
      const developer = ['/Library/Developer/CommandLineTools', '/Applications/Xcode.app/Contents/Developer']
        .find(path => existsSync(`${path}/usr/bin/python3`))
      if (developer === undefined) throw new HarnessError('Python requires Xcode or its Command Line Tools.', UNAVAILABLE)
      return {
        argv: [`${developer}/usr/bin/python3`, '-I', '-S', '-B', '-c', code],
        rules: [
          '(allow file-read-metadata (literal "/Library") (literal "/Library/Developer") (literal "/Applications")',
          `  (literal "/Applications/Xcode.app") (literal "/Applications/Xcode.app/Contents") (subpath "${developer}"))`,
          `(allow file-read* (literal "${developer}/usr/bin/python3"))`,
          `(allow process-exec file-read* file-map-executable (subpath "${developer}/Library/Frameworks/Python3.framework"))`,
        ],
      }
    }
    default:
      throw new HarnessError('Choose shell, javascript, typescript, or python for restricted execution.', UNAVAILABLE)
  }
}

function seatbelt(spec: RestrictedRunSpec) {
  const params: string[] = []
  // 路径通过参数传递，不能让目录名变成可执行的策略表达式。
  const parameter = (value: string) => {
    const name = `P${params.length}`
    params.push('-D', `${name}=${value}`)
    return `(param "${name}")`
  }
  const { argv, rules } = interpreter(spec, parameter)
  for (const { root } of spec.roots) rules.push(`(allow file-read* (subpath ${parameter(root)}))`)
  for (const root of spec.excludedRoots ?? []) {
    rules.push(`(deny file-read* file-map-executable process-exec (subpath ${parameter(root)}))`)
  }
  const profile = [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    '(allow process-exec file-read* file-map-executable (subpath "/bin") (subpath "/usr/bin"))',
    '(allow file-read* file-map-executable (subpath "/usr/lib") (subpath "/System/Library"))',
    '(allow file-read* (literal "/") (literal "/dev/null") (literal "/dev/urandom"))',
    '(allow file-write* (literal "/dev/null"))',
    ...rules,
  ].join('\n')
  return ['/usr/bin/sandbox-exec', ...params, '-p', profile, '--', ...argv]
}

async function collect(handle: SubprocessHandle, budget: number, stop: AbortController, signal: AbortSignal) {
  const overflow = new HarnessError('Reduce the command output.', 'CONTEXT_MODE_RESTRICTED_OUTPUT')
  let received = 0
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  async function capture(stream: NodeJS.ReadableStream | undefined, chunks: Buffer[]) {
    if (!stream) throw new HarnessError('Restricted process output is unavailable.', FAILED)
    stream.on('data', (data: Buffer) => {
      if (signal.aborted) return
      received += data.length
      if (received > budget) stop.abort(overflow)
      else chunks.push(data)
    })
    await finished(stream, { signal, cleanup: true })
  }
  try {
    const [outcome] = await Promise.all([
      handle.done.finally(() => { handle.terminate() }),
      capture(handle.stdout, stdout),
      capture(handle.stderr, stderr),
    ])
    signal.throwIfAborted()
    if (outcome.exitCode === null) throw new HarnessError(`Restricted process stopped by ${outcome.signal}.`, FAILED)
    const out = Buffer.concat(stdout).toString()
    const err = Buffer.concat(stderr).toString()
    // 非 UTF-8 字节解码成替换字符后可能超过原始字节数。
    if (Buffer.byteLength(out) + Buffer.byteLength(err) > budget) throw overflow
    return { stdout: out, stderr: err, exitCode: outcome.exitCode }
  } finally {
    handle.terminate()
    handle.stdout?.destroy()
    handle.stderr?.destroy()
    await handle.waitForExit()
  }
}

/**
 * 在本地进程服务中启动只读、无网络的沙箱，拒绝无隔离保障的运行环境。
 * @param subprocess - Host 已确认与本机共享文件系统的进程服务。
 * @param spec - 本次审批范围、程序和预算。
 * @returns 进程退出并回收受管进程组后的结果。
 * @throws 若无法隔离、越界、超量或超时，抛出 HarnessError；取消时保留调用方原因。
 */
export async function runRestricted(subprocess: SubprocessRuntime, spec: RestrictedRunSpec): Promise<RestrictedRunResult> {
  spec.signal.throwIfAborted()
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec')) {
    throw new HarnessError('Restricted execution requires macOS sandbox-exec.', UNAVAILABLE)
  }
  const stop = new AbortController()
  const signal = AbortSignal.any([spec.signal, stop.signal])
  const timer = setTimeout(() => {
    stop.abort(new HarnessError('Restricted execution timed out.', 'CONTEXT_MODE_RESTRICTED_TIMEOUT'))
  }, spec.timeoutMs)
  try {
    const { directory, input } = await paths(spec).catch((cause: unknown) => {
      if (cause instanceof HarnessError) throw cause
      throw new HarnessError('Could not verify the approved paths.', DENIED, { cause })
    })
    const argv = ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', 'HOME=/var/empty', 'LANG=en_US.UTF-8']
    if (input !== undefined) argv.push(`CTX_FILE=${input}`)
    argv.push(...seatbelt(spec))
    signal.throwIfAborted()
    const handle = subprocess.spawn({
      argv, cwd: directory, signal, graceMs: spec.graceMs,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    })
    return await collect(handle, spec.maxOutputBytes, stop, signal)
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof HarnessError) throw cause
    throw new HarnessError('Could not start or collect the restricted process.', FAILED, { cause })
  } finally {
    clearTimeout(timer)
  }
}
