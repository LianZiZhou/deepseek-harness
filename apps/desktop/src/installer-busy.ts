/** Windows 安装前确认没有其他进程占用应用主程序。 */

import { execFile } from 'node:child_process'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { HarnessError } from '@deepseek-ai/dsh-error'

const run = promisify(execFile)

/** 安装目录之外的 Node 及其依赖；用应用主程序查询会让查询进程自身成为占用者。 */
export interface InstallationQueryRuntime {
  readonly execPath: string
  /** 含 `node_modules/koffi` 的运行目录。 */
  readonly runtimeRoot: string
}

// RM_PROCESS_INFO 固定为 668 字节，首个 DWORD 是进程号。Restart Manager 只查询登记的文件，此处从不请求关闭进程。
const queryUsers = `
const [root, library, file] = process.argv.slice(1)
const koffi = require('node:module').createRequire(root)('koffi')
const manager = koffi.load(library)
const start = manager.func('uint32_t __stdcall RmStartSession(_Out_ uint32_t *session, uint32_t flags, _Out_ uint8_t *key)')
const register = manager.func('uint32_t __stdcall RmRegisterResources(uint32_t session, uint32_t files, const char16_t **names, uint32_t applications, void *processes, uint32_t services, void *serviceNames)')
const list = manager.func('uint32_t __stdcall RmGetList(uint32_t session, _Out_ uint32_t *needed, _Inout_ uint32_t *count, _Out_ uint8_t *processes, _Out_ uint32_t *reasons)')
const end = manager.func('uint32_t __stdcall RmEndSession(uint32_t session)')
const check = (code, name) => { if (code !== 0) throw new Error(name + ' failed with ' + code) }
const session = [0]
check(start(session, 0, Buffer.alloc(66)), 'RmStartSession')
try {
  check(register(session[0], 1, [file], 0, null, 0, null), 'RmRegisterResources')
  let capacity = 64
  for (let attempt = 1; ; attempt++) {
    const needed = [0], count = [capacity], reasons = [0], processes = Buffer.alloc(capacity * 668)
    const code = list(session[0], needed, count, processes, reasons)
    if (code === 234 && attempt < 4) { capacity = needed[0] + 16; continue }
    check(code, 'RmGetList')
    process.stdout.write(JSON.stringify(Array.from({ length: count[0] }, (_, index) => processes.readUInt32LE(index * 668))))
    break
  }
} finally { end(session[0]) }
`

function parsePids(output: string): number[] {
  const value: unknown = JSON.parse(output)
  if (!Array.isArray(value) || !value.every(pid => Number.isSafeInteger(pid) && pid > 0)) {
    throw new HarnessError('desktop update: invalid installation usage answer', 'DESKTOP_INSTALLATION_USAGE_INVALID')
  }
  return value as number[]
}

/**
 * 通过 Restart Manager 查询哪些其他进程正在使用应用主程序。每次调用启动一个短暂的子进程，只应在即将安装时调用。
 * @param runtime - 安装目录之外的 Node 运行时。
 * @param executable - 已安装主程序的绝对路径。
 * @param own - 读取本应用会随退出结束的进程号，必须包含正在使用主程序的当前进程；查询前后各读取一次。
 * @returns 其他占用者的进程号；为空时可以替换安装目录。之后新启动的进程仍由安装程序检查。
 * @throws 查询失败、超时，或结果中没有当前进程因而不可信时拒绝。
 */
export async function otherInstallationUsers(
  runtime: InstallationQueryRuntime, executable: string, own: () => readonly number[],
): Promise<number[]> {
  const system = process.env.SystemRoot ?? process.env.WINDIR
  if (!system || !win32.isAbsolute(system) || !win32.isAbsolute(executable)) {
    throw new HarnessError('desktop update: installation usage needs absolute Windows paths', 'DESKTOP_INSTALLATION_USAGE_PATH')
  }
  const before = own()
  const { stdout } = await run(runtime.execPath, ['-e', queryUsers,
    join(runtime.runtimeRoot, 'package.json'), win32.join(system, 'System32', 'rstrtmgr.dll'), executable,
  ], { env: { SystemRoot: system, WINDIR: system }, cwd: runtime.runtimeRoot, windowsHide: true, timeout: 15_000 })
  const users = parsePids(stdout)
  if (!users.includes(process.pid)) {
    throw new HarnessError('desktop update: installation usage omits the running application', 'DESKTOP_INSTALLATION_USAGE_INCOMPLETE')
  }
  const owned = new Set([process.pid, ...before, ...own()])
  return users.filter(pid => !owned.has(pid))
}
