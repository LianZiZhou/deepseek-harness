/**
 * CLI command handlers for background session supervision (`--bg`, `agents`,
 * `attach`, `logs`, `stop`, `kill`, `respawn`, `rm`, and internal `_bg-daemon`).
 *
 * @module @deepseek-ai/dsh-bg-supervisor/cli
 */

import { BgSupervisorClient } from './client.ts'
import { BgSupervisorDaemon } from './daemon.ts'
import type { BgSessionState } from './types.ts'

/** Normalized background CLI subcommand routed from `apps/cli`. */
export type BgCliInvocation =
  | {
    subcommand: 'spawn'
    profile: string
    fromDefaultProfile?: string | undefined
    patches: string[]
    args: string[]
    cwd?: string
    worktreePath?: string
    json?: boolean
  }
  | { subcommand: 'agents'; args: string[] }
  | { subcommand: 'attach'; args: string[] }
  | { subcommand: 'logs'; args: string[] }
  | { subcommand: 'stop'; args: string[] }
  | { subcommand: 'kill'; args: string[] }
  | { subcommand: 'respawn'; args: string[] }
  | { subcommand: 'rm'; args: string[] }
  | { subcommand: '_bg-daemon'; args: string[] }

/** 后台命令使用的输出通道、工作目录和可覆盖的进程环境。 */
export interface BgCliIo {
  stdout: (text: string) => void
  stderr: (text: string) => void
  cwd: () => string
  dshHome?: string
  env?: NodeJS.ProcessEnv
}

const DEFAULT_IO: BgCliIo = {
  stdout: (text: string) => { process.stdout.write(text) },
  stderr: (text: string) => { process.stderr.write(text) },
  cwd: () => process.cwd(),
}

function formatAge(createdAt: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - createdAt) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/**
 * 按输入顺序排版后台会话。缺少摘要时显示工作目录。
 * @param sessions - 要展示的会话状态。
 * @param now - 计算会话存续时间的基准时间，以 Unix 毫秒计。
 * @returns 以换行符结尾的纯文本表格，或没有后台会话时的提示。
 */
export function formatAgentsTable(sessions: readonly BgSessionState[], now = Date.now()): string {
  if (sessions.length === 0) return 'No background sessions.\n'
  const header = ['ID', 'STATUS', 'PROFILE', 'PID', 'AGE', 'SUMMARY']
  const rows = sessions.map(s => [
    s.id,
    s.status,
    s.profile,
    s.pid !== undefined ? String(s.pid) : '-',
    formatAge(s.createdAt, now),
    s.summary ?? s.cwd,
  ])
  const widths = header.map((col, i) => Math.max(col.length, ...rows.map(r => r[i]?.length ?? 0)))
  const fmt = (cols: string[]) => cols.map((col, i) => col.padEnd(widths[i] ?? 0)).join('  ').trimEnd()
  return `${[fmt(header), ...rows.map(fmt)].join('\n')}\n`
}

function hasFlag(args: readonly string[], ...flags: string[]): boolean {
  return args.some(arg => flags.includes(arg))
}

function firstPositional(args: readonly string[], valueFlags: readonly string[] = []): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const token = args[i]
    if (token === undefined) continue
    if (valueFlags.includes(token)) {
      i++
      continue
    }
    if (token.startsWith('-')) continue
    return token
  }
  return undefined
}

function readFlagValue(args: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const token = args[i]
    if (token === undefined) continue
    if (token === flag) return args[i + 1]
    if (token.startsWith(`${flag}=`)) return token.slice(flag.length + 1)
  }
  return undefined
}

/**
 * 执行一个后台管理命令，由调用方决定何时退出进程。
 * @param invocation - 已选定的子命令及其参数。
 * @param io - 覆盖进程默认的输出、目录或环境。
 * @returns 建议的退出码，成功为 0，参数缺失或命令报错时为 1。
 */
export async function runBgCliCommand(
  invocation: BgCliInvocation,
  io: Partial<BgCliIo> = {},
): Promise<number> {
  const resolvedIo: BgCliIo = { ...DEFAULT_IO, ...io }
  const client = new BgSupervisorClient({
    ...resolvedIo.dshHome !== undefined ? { dshHome: resolvedIo.dshHome } : {},
    ...resolvedIo.env !== undefined ? { env: resolvedIo.env } : {},
  })

  try {
    switch (invocation.subcommand) {
      case '_bg-daemon': {
        const daemon = new BgSupervisorDaemon({
          ...resolvedIo.dshHome !== undefined ? { dshHome: resolvedIo.dshHome } : {},
        })
        await daemon.start()
        await new Promise<void>((resolve) => {
          const shutdown = (): void => {
            void daemon.close().finally(resolve)
          }
          process.once('SIGTERM', shutdown)
          process.once('SIGINT', shutdown)
        })
        return 0
      }

      case 'spawn': {
        const summary = invocation.args.length > 0 ? invocation.args.join(' ').slice(0, 80) : undefined
        const session = await client.spawn({
          profile: invocation.profile,
          args: invocation.args,
          patches: invocation.patches,
          ...invocation.fromDefaultProfile !== undefined ? { fromDefaultProfile: invocation.fromDefaultProfile } : {},
          cwd: invocation.cwd ?? resolvedIo.cwd(),
          ...invocation.worktreePath !== undefined ? { worktreePath: invocation.worktreePath } : {},
          ...summary !== undefined ? { summary } : {},
        })
        if (invocation.json === true) {
          resolvedIo.stdout(`${JSON.stringify(session, null, 2)}\n`)
        } else {
          resolvedIo.stdout(`Started background session ${session.id} (profile: ${session.profile}, pid: ${session.pid ?? '?'})\n`)
          resolvedIo.stdout(`  dsh attach ${session.id}   # attach interactively (Ctrl+] to detach)\n`)
          resolvedIo.stdout(`  dsh logs ${session.id}     # view output logs\n`)
          resolvedIo.stdout(`  dsh stop ${session.id}     # stop gracefully\n`)
        }
        return 0
      }

      case 'agents': {
        const json = hasFlag(invocation.args, '--json')
        const sessions = await client.list()
        if (json) {
          resolvedIo.stdout(`${JSON.stringify(sessions, null, 2)}\n`)
        } else {
          resolvedIo.stdout(formatAgentsTable(sessions))
        }
        return 0
      }

      case 'logs': {
        const follow = hasFlag(invocation.args, '-f', '--follow')
        const linesRaw = readFlagValue(invocation.args, '--lines') ?? readFlagValue(invocation.args, '-n')
        const lines = linesRaw !== undefined ? Number.parseInt(linesRaw, 10) : 200
        const id = firstPositional(invocation.args, ['--lines', '-n'])
        if (id === undefined) {
          resolvedIo.stderr('usage: dsh logs <id> [--lines N] [--follow]\n')
          return 1
        }
        if (!follow) {
          const { content } = await client.logs(id, Number.isFinite(lines) ? lines : 200)
          if (content.length > 0) resolvedIo.stdout(content.endsWith('\n') ? content : `${content}\n`)
          return 0
        }
        const handle = await client.attach(id, (chunk) => { resolvedIo.stdout(chunk) }, {
          lines: Number.isFinite(lines) ? lines : 200,
          followOnly: true,
        })
        const onSigInt = (): void => { handle.detach() }
        process.once('SIGINT', onSigInt)
        await handle.done
        process.off('SIGINT', onSigInt)
        return 0
      }

      case 'attach': {
        const id = firstPositional(invocation.args, ['--lines', '-n'])
        if (id === undefined) {
          resolvedIo.stderr('usage: dsh attach <id>\n')
          return 1
        }
        const linesRaw = readFlagValue(invocation.args, '--lines') ?? readFlagValue(invocation.args, '-n')
        const lines = linesRaw !== undefined ? Number.parseInt(linesRaw, 10) : 200
        const handle = await client.attach(id, (chunk) => { resolvedIo.stdout(chunk) }, {
          lines: Number.isFinite(lines) ? lines : 200,
        })
        const isTTY =  process.stdin.isTTY
        if (isTTY && typeof process.stdin.setRawMode === 'function') {
          process.stdin.setRawMode(true)
        }
        process.stdin.resume()
        let detachedByUser = false
        const onData = (chunk: Buffer): void => {
          // Ctrl+] (0x1d) detaches cleanly without killing the background session.
          if (chunk.includes(0x1d)) {
            detachedByUser = true
            handle.detach()
            return
          }
          handle.sendStdin(chunk.toString('utf8'))
        }
        process.stdin.on('data', onData)
        try {
          await handle.done
        } finally {
          process.stdin.off('data', onData)
          if (isTTY && typeof process.stdin.setRawMode === 'function') {
            process.stdin.setRawMode(false)
          }
          process.stdin.pause()
        }
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The stdin listener sets it.
        if (detachedByUser) {
          resolvedIo.stderr(`\nDetached from background session ${handle.session.id} (still running).\n`)
        }
        return 0
      }

      case 'stop': {
        const id = firstPositional(invocation.args, ['--timeout'])
        if (id === undefined) {
          resolvedIo.stderr('usage: dsh stop <id>\n')
          return 1
        }
        const session = await client.stop(id)
        resolvedIo.stdout(`Stopped background session ${session.id} (status: ${session.status})\n`)
        return 0
      }

      case 'kill': {
        const id = firstPositional(invocation.args)
        if (id === undefined) {
          resolvedIo.stderr('usage: dsh kill <id>\n')
          return 1
        }
        const session = await client.kill(id)
        resolvedIo.stdout(`Killed background session ${session.id} (status: ${session.status})\n`)
        return 0
      }

      case 'respawn': {
        const id = firstPositional(invocation.args)
        if (id === undefined) {
          resolvedIo.stderr('usage: dsh respawn <id>\n')
          return 1
        }
        const session = await client.respawn(id)
        resolvedIo.stdout(`Respawned background session ${session.id} (pid: ${session.pid ?? '?'}, spawn #${session.spawnCount})\n`)
        return 0
      }

      case 'rm': {
        const id = firstPositional(invocation.args)
        if (id === undefined) {
          resolvedIo.stderr('usage: dsh rm <id> [--force] [--force-remove-worktree] [--discard-unpushed]\n')
          return 1
        }
        const removedId = await client.remove(id, {
          force: hasFlag(invocation.args, '-f', '--force'),
          forceRemoveWorktree: hasFlag(invocation.args, '--force-remove-worktree'),
          discardUnpushed: hasFlag(invocation.args, '--discard-unpushed'),
        })
        resolvedIo.stdout(`Removed background session ${removedId}\n`)
        return 0
      }
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    resolvedIo.stderr(`error: ${message}\n`)
    return 1
  }
}
