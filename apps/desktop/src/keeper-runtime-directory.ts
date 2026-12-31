/** Keeper 运行目录和交接记录的本机账户权限检查。 */

import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

// Windows 的 stat 不提供所有者 SID 或 DACL。仅信任本账户、系统和本机管理员。
const checkAcl = [
  "$ErrorActionPreference = 'Stop'",
  '$identity = [Security.Principal.WindowsIdentity]::GetCurrent()',
  '$me = $identity.User.Value',
  '$sid = [Security.Principal.SecurityIdentifier]',
  '$entry = [IO.FileInfo]::new($env:KEEPER_PATH)',
  'if ($env:KEEPER_KIND -eq "directory") { $entry = [IO.DirectoryInfo]::new($env:KEEPER_PATH) }',
  'if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }',
  '$acl = $entry.GetAccessControl()',
  '$owner = $acl.GetOwner($sid).Value',
  '$private = $env:KEEPER_PRIVATE -eq "1"',
  'if ($owner -ne $me) {',
  '  $principal = [Security.Principal.WindowsPrincipal]::new($identity)',
  '  if ($owner -ne "S-1-5-32-544" -or -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { return }',
  '  $private = $true',
  '}',
  '$read = [Security.AccessControl.FileSystemRights]"ReadAndExecute, Synchronize"',
  '$both = [Security.AccessControl.InheritanceFlags]"ContainerInherit, ObjectInherit"',
  '$inherited = $false',
  '$owned = $false',
  'foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {',
  '  if ($rule.AccessControlType -ne "Allow") { continue }',
  '  $id = $rule.IdentityReference.Value',
  '  if ($id -eq $me) {',
  '    if (-not ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { $owned = $true }',
  '    $limited = $rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::NoPropagateInherit',
  '    if ($rule.InheritanceFlags -eq $both -and -not $limited) { $inherited = $true }',
  '  }',
  '  if ($id -in @($me, "S-1-5-18", "S-1-5-32-544")) { continue }',
  '  if ($private -or ($rule.FileSystemRights -band (-bnot [int]$read))) { return }',
  '}',
  'if (-not $owned -or ($env:KEEPER_KIND -eq "directory" -and -not $inherited)) { return }',
  '[Console]::Out.Write("owned")',
].join('\n')

/**
 * 验证普通目录或文件的所有者和访问权限，不跟随符号链接或目录联接。
 * @param path - 本机绝对路径。
 * @param forbidden - 禁止其他用户写入（0o022）或访问（0o077）。
 * @param kind - 默认检查目录；交接记录使用 file。
 * @returns 权限满足要求时为 true；路径不存在或权限查询失败时拒绝。
 */
export async function ownedDirectory(path: string, forbidden: number, kind: 'file' | 'directory' = 'directory'): Promise<boolean> {
  const stat = await lstat(path)
  if (kind === 'file' ? !stat.isFile() : !stat.isDirectory()) return false
  if (process.platform !== 'win32') return stat.uid === process.getuid?.() && (stat.mode & forbidden) === 0
  const system = process.env.SystemRoot ?? process.env.WINDIR
  if (!system || !isAbsolute(system) || !/^[A-Za-z]:[\\/]/u.test(path)) return false
  if (relative(path, await realpath(path)) !== '') return false
  const shell = join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const check = run(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', checkAcl], {
    env: { SystemRoot: system, WINDIR: system, KEEPER_PATH: path, KEEPER_KIND: kind, KEEPER_PRIVATE: forbidden === 0o077 ? '1' : '0' },
    windowsHide: true, timeout: 15_000,
  })
  // PowerShell 只从参数和环境读取本次检查，不能等待父进程的标准输入。
  check.child.stdin?.end()
  const { stdout } = await check
  return stdout.trim() === 'owned'
}
