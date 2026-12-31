/** 各平台重连测试使用的当前用户独占目录。 */

import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

/**
 * 创建仅当前用户能访问的临时目录，不继承 Windows 测试机临时目录的共享权限。
 * @returns 调用方负责删除的绝对路径。
 */
export async function privateKeeperDirectory(): Promise<string> {
  const path = await mkdtemp(join(await realpath(tmpdir()), 'dsh-keeper-spec-'))
  if (process.platform !== 'win32') return path
  const system = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:/Windows'
  const shell = join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$acl = [Security.AccessControl.DirectorySecurity]::new()',
    '$acl.SetOwner($me)',
    '$acl.SetAccessRuleProtection($true, $false)',
    '$rule = [Security.AccessControl.FileSystemAccessRule]::new($me, "FullControl", "ContainerInherit, ObjectInherit", "None", "Allow")',
    '$acl.AddAccessRule($rule)',
    '[IO.Directory]::SetAccessControl($env:KEEPER_PATH, $acl)',
  ].join('\n')
  try {
    await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { SystemRoot: system, WINDIR: system, KEEPER_PATH: path }, windowsHide: true, timeout: 15_000,
    })
    return path
  } catch (error) {
    await rm(path, { recursive: true, force: true })
    throw error
  }
}
