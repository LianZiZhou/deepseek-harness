/** Web 父进程的本机控制入口：按平台选择换代触发方式和退出信号。 */

import { createInterface } from 'node:readline'

/** Windows 上从父进程标准输入触发换代的整行命令。 */
export const WEB_UPGRADE_COMMAND = 'upgrade'
/** Windows 上从父进程标准输入正常停止 Web 的整行命令；退出码为 0。 */
export const WEB_STOP_COMMAND = 'stop'

const COMMAND_HELP = `type "${WEB_UPGRADE_COMMAND}" to replace the running version or "${WEB_STOP_COMMAND}" to exit, then press Enter`

/** 控制入口调用的父进程操作。 */
export interface WebSupervisorActions {
  /** 请求换代。 */
  readonly upgrade: () => void
  /** 以指定退出码停止全部子进程。 */
  readonly stop: (code: number) => void
  /** 向操作者报告一行状态。 */
  readonly log: (message: string) => void
}

/**
 * 开始接收换代和退出请求。POSIX 用 SIGHUP 换代；Windows 关闭控制台时也会产生 SIGHUP，
 * 因此在 Windows 上它表示退出。Windows 改从标准输入读取 {@link WEB_UPGRADE_COMMAND} 和 {@link WEB_STOP_COMMAND}，
 * 无法产生控制台信号的本机调用方也能正常停止。
 * @param platform - 决定触发方式的平台。
 * @param actions - 收到请求时执行的操作。
 * @returns 移除信号监听并停止读取标准输入，使进程可以自然退出。
 */
export function listenForWebControl(platform: NodeJS.Platform, actions: WebSupervisorActions): () => void {
  const { upgrade, stop, log } = actions
  const interrupt = (): void => { stop(130) }
  const terminate = (): void => { stop(0) }
  const windows = platform === 'win32'
  const signals: [NodeJS.Signals, () => void][] = [
    ['SIGINT', interrupt],
    ['SIGTERM', terminate],
    ...windows
      ? [['SIGBREAK', interrupt], ['SIGHUP', terminate]] satisfies [NodeJS.Signals, () => void][]
      : [['SIGHUP', upgrade]] satisfies [NodeJS.Signals, () => void][],
  ]
  for (const [signal, listener] of signals) process.on(signal, listener)
  const closeInput = windows ? readCommands(upgrade, terminate, log) : undefined
  return () => {
    for (const [signal, listener] of signals) process.off(signal, listener)
    closeInput?.()
  }
}

function readCommands(upgrade: () => void, terminate: () => void, log: (message: string) => void): () => void {
  // 保持控制台的行输入模式，Ctrl+C 仍由系统转换为 SIGINT。
  const lines = createInterface({ input: process.stdin, terminal: false })
  const closed = (): void => { log('standard input closed; restart dsh web to use another version') }
  const failed = (error: Error): void => { log(`cannot read standard input: ${error.message}`) }
  lines.on('line', (line) => {
    const command = line.trim()
    if (command === WEB_UPGRADE_COMMAND) upgrade()
    else if (command === WEB_STOP_COMMAND) terminate()
    else if (command !== '') log(`unknown command; ${COMMAND_HELP}`)
  })
  lines.once('close', closed)
  process.stdin.on('error', failed)
  log(COMMAND_HELP)
  return () => {
    lines.off('close', closed)
    lines.close()
    process.stdin.off('error', failed)
  }
}
