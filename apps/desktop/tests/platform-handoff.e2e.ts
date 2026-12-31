/** 构建后的 Desktop Host 与真实 PTY 跨 Main 换代；无需 Electron 窗口或模型凭据。 */

import { execFile } from 'node:child_process'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { DesktopHostKeepers } from '../src/host-keepers.ts'
import { waitForKeeperExit } from '../src/keeper-bridge.ts'
import { privateKeeperDirectory } from './fixtures/keeper-directory.ts'
import { prepareDesktopHome, repository } from './harness.ts'

const executable = process.platform === 'win32' ? 'node.exe' : 'node'

async function copyNode(source: string, destination: string): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  await copyFile(source, destination)
  // Homebrew 的 Node 动态加载同级或相邻 lib 目录中的运行库。
  if (process.platform === 'darwin' && 'node_shared' in process.config.variables && process.config.variables.node_shared === true) {
    const library = `libnode.${process.versions.modules}.dylib`
    const lib = join(dirname(destination), '..', 'lib')
    await mkdir(lib)
    await copyFile(join(dirname(source), '..', 'lib', library), join(lib, library))
  }
}

it('keeps a writable PTY in the original Host after removing the installation and replacing Main', { retry: 0 }, async () => {
  const root = await privateKeeperDirectory()
  const directory = join(root, 'handoff')
  try {
    const { project, paths, home } = await prepareDesktopHome(root)
    const install = join(root, 'install')
    const oldMain = join(install, 'bin', executable)
    const primary = join(root, 'runtime', 'primary-runtime')
    const node = join(primary, 'dependencies', 'node', 'bin', executable)
    await copyNode(process.execPath, oldMain)
    await copyNode(oldMain, node)
    // 用相同的交互程序验证 Unix PTY 和 Windows ConPTY，回显的输入本身不含 PID。
    const script = [
      "require('node:readline').createInterface({ input: process.stdin, terminal: false })",
      "  .on('line', line => console.log('reply-' + line + '-' + process.pid))",
      "console.log('listening')",
    ].join('\n')
    await writeFile(join(paths.profile, 'cordis.patch.yml'), JSON.stringify([
      { id: 'terminal-controller', config: { shell: { path: node, name: 'node', args: ['-e', script] } } },
    ]))
    const run = async (main: string, phase: 'before' | 'after') => {
      const { stdout } = await promisify(execFile)(main, [
        '--import', 'tsx/esm', join(repository, 'apps/desktop/tests/fixtures/platform-handoff.ts'),
        phase, project, paths.profile, primary, node, directory,
      ], {
        cwd: repository, timeout: 50_000, windowsHide: true,
        env: {
          PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
          ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
          DSH_HOME: home, DSH_CLIENT_VERSION: '1.2.3', DSH_TELEMETRY_MODE: 'DISABLED', HOME: home, USERPROFILE: home,
          APPDATA: home, LOCALAPPDATA: home, TMPDIR: root, TEMP: root, TMP: root,
        },
      })
      return JSON.parse(stdout) as { main: number; host: number; terminal: number; reclaimed: number[] }
    }
    const first = await run(oldMain, 'before')
    process.kill(first.host, 0)
    process.kill(first.terminal, 0)
    await rm(install, { recursive: true, maxRetries: 5 })
    const next = await run(process.execPath, 'after')
    expect(next.main).not.toBe(first.main)
    expect(next.host).not.toBe(first.host)
    expect(next.terminal).toBe(first.terminal)
    expect(next.reclaimed).toEqual([first.host])
    await waitForKeeperExit(first.terminal)
  } finally {
    vi.unstubAllEnvs()
    // 安装目录删除失败时，旧 Main 已经退出，只有交接记录能找到仍在运行的 Host。
    const recovery = new DesktopHostKeepers({ directory, leaseMs: 60_000 })
    try { await recovery.restoreAfterInstall() } finally {
      try { await recovery.stop() } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
    }
  }
})
