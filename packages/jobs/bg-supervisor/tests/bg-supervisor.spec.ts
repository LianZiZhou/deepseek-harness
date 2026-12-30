import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertNotSelfAttach,
  BgSessionStore,
  BgSupervisorClient,
  BgSupervisorDaemon,
  BgSupervisorRpcError,
  checkWorktreeRemovalGuard,
  DSH_BG_SESSION_ID_ENV,
  formatAgentsTable,
  inspectWorktree,
  runBgCliCommand,
  SelfAttachError,
} from '../src/index.ts'

const tempDirs: string[] = []
const runningDaemons: BgSupervisorDaemon[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function startTestDaemon(dshHome: string): Promise<BgSupervisorDaemon> {
  const daemon = new BgSupervisorDaemon({ dshHome })
  await daemon.start()
  runningDaemons.push(daemon)
  return daemon
}

async function until<T>(read: () => Promise<T | undefined> | T | undefined, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await read()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  throw new Error('condition not reached before timeout')
}

afterEach(async () => {
  while (runningDaemons.length > 0) {
    const daemon = runningDaemons.pop()!
    await daemon.close({ killChildren: true })
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('bg-supervisor daemon & client (#11)', () => {
  it('spawns, lists, attaches/detaches without killing, reads logs, stops, respawns, and removes sessions', async () => {
    const dshHome = makeTempDir('dsh-bg-home-')
    const workdir = makeTempDir('dsh-bg-cwd-')
    await startTestDaemon(dshHome)
    const client = new BgSupervisorClient({ dshHome })

    const ping = await client.ping()
    expect(ping?.pid).toBe(process.pid)

    // Spawn an interactive Node script that prints its DSH_BG_SESSION_ID and echoes stdin lines.
    const script = [
      `console.log('BOOT:' + process.env.${DSH_BG_SESSION_ID_ENV});`,
      'process.stdin.setEncoding(\'utf8\');',
      'process.stdin.on(\'data\', (chunk) => { process.stdout.write(\'ECHO:\' + chunk); });',
      'setInterval(() => {}, 1000);',
    ].join(' ')

    const spawned = await client.spawn({
      profile: 'headless',
      args: ['interactive-task'],
      cwd: workdir,
      summary: 'interactive echo session',
      command: process.execPath,
      commandArgs: ['-e', script],
    })
    expect(spawned.id).toMatch(/^[0-9a-f]{8}$/)
    expect(spawned.status).toBe('running')
    expect(spawned.pid).toBeGreaterThan(0)
    expect(spawned.spawnCount).toBe(1)

    // Wait for boot output in logs (resolved via short prefix!).
    const prefix = spawned.id.slice(0, 4)
    const bootLogs = await until(async () => {
      const { content } = await client.logs(prefix)
      return content.includes(`BOOT:${spawned.id}`) ? content : undefined
    })
    expect(bootLogs).toContain(`BOOT:${spawned.id}`)

    // Attach, exchange stdin/stdout, then detach without killing the session.
    let received = ''
    const handle = await client.attach(prefix, (chunk) => { received += chunk })
    expect(handle.session.id).toBe(spawned.id)
    handle.sendStdin('hello-bg\n')
    await until(() => (received.includes('ECHO:hello-bg') ? true : undefined))
    handle.detach()
    await handle.done

    // Session is still running after detach.
    const listed = await client.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.status).toBe('running')

    // Graceful stop terminates it cleanly.
    const stopped = await client.stop(prefix)
    expect(['exited', 'killed']).toContain(stopped.status)

    // Respawn starts a fresh process with spawnCount === 2.
    const respawned = await client.respawn(prefix)
    expect(respawned.status).toBe('running')
    expect(respawned.spawnCount).toBe(2)

    // Force-kill & remove cleans up the session.
    const killed = await client.kill(prefix)
    expect(['exited', 'killed']).toContain(killed.status)

    const removedId = await client.remove(prefix)
    expect(removedId).toBe(spawned.id)
    expect(await client.list()).toEqual([])
  })

  it('refuses recursive self-attach when DSH_BG_SESSION_ID matches target session', async () => {
    const dshHome = makeTempDir('dsh-bg-self-')
    const workdir = makeTempDir('dsh-bg-self-cwd-')
    await startTestDaemon(dshHome)

    const spawner = new BgSupervisorClient({ dshHome })
    const session = await spawner.spawn({
      profile: 'headless',
      args: [],
      cwd: workdir,
      command: process.execPath,
      commandArgs: ['-e', 'setTimeout(() => {}, 5000)'],
    })

    expect(() => {
      assertNotSelfAttach(session.id, { [DSH_BG_SESSION_ID_ENV]: session.id })
    }).toThrow(SelfAttachError)

    const selfClient = new BgSupervisorClient({
      dshHome,
      env: { [DSH_BG_SESSION_ID_ENV]: session.id },
    })
    await expect(selfClient.attach(session.id.slice(0, 5), () => {})).rejects.toThrow(SelfAttachError)
  })

  it('opens the log before the launch returns, and fails the launch when it cannot', async () => {
    const dshHome = makeTempDir('dsh-bg-log-')
    const daemon = await startTestDaemon(dshHome)
    const request = { profile: 'headless', args: [], cwd: dshHome, command: process.execPath, commandArgs: ['-e', ''] }
    expect(existsSync(daemon.spawnSession(request).logPath)).toBe(true)

    vi.spyOn(daemon.store, 'logPath').mockReturnValue(join(dshHome, 'missing', 'output.log'))
    expect(() => daemon.spawnSession(request)).toThrow('ENOENT')
    expect(daemon.activeCount).toBe(1)
  })

  it('rejects ambiguous short-id prefixes cleanly', () => {
    const dshHome = makeTempDir('dsh-bg-prefix-')
    const store = new BgSessionStore(dshHome)
    const now = Date.now()
    for (const id of ['abcd1111', 'abcd2222']) {
      store.writeState({
        id,
        profile: 'headless',
        args: [],
        patches: [],
        cwd: dshHome,
        status: 'exited',
        createdAt: now,
        updatedAt: now,
        logPath: store.logPath(id),
        spawnCount: 1,
      })
    }
    expect(store.resolveId('abcd1').id).toBe('abcd1111')
    expect(() => store.resolveId('abcd')).toThrow(/ambiguous session id prefix "abcd"/)
    expect(() => store.resolveId('ffff')).toThrow(/not found/)
  })

  it('enforces two-step dirty worktree and unpushed commit removal guards', async () => {
    expect(checkWorktreeRemovalGuard({ isWorktree: false, dirtyFiles: [], unpushedCommits: 0 }).allowed).toBe(true)
    const dirtyBlock = checkWorktreeRemovalGuard({ isWorktree: true, dirtyFiles: ['M a.ts'], unpushedCommits: 2 })
    expect(dirtyBlock.allowed).toBe(false)
    expect(dirtyBlock.code).toBe('WORKTREE_DIRTY')

    const unpushedBlock = checkWorktreeRemovalGuard(
      { isWorktree: true, dirtyFiles: ['M a.ts'], unpushedCommits: 2 },
      { forceRemoveWorktree: true },
    )
    expect(unpushedBlock.allowed).toBe(false)
    expect(unpushedBlock.code).toBe('WORKTREE_UNPUSHED')

    const confirmed = checkWorktreeRemovalGuard(
      { isWorktree: true, dirtyFiles: ['M a.ts'], unpushedCommits: 2 },
      { forceRemoveWorktree: true, discardUnpushed: true },
    )
    expect(confirmed.allowed).toBe(true)

    // Real git repo integration check via client.remove().
    const dshHome = makeTempDir('dsh-bg-wt-home-')
    const repoDir = makeTempDir('dsh-bg-wt-repo-')
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' })
    writeFileSync(join(repoDir, 'file.txt'), 'v1\n', 'utf8')
    execFileSync('git', ['add', 'file.txt'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })
    // Leave an uncommitted dirty change as well (so both dirtyFiles > 0 and unpushedCommits > 0).
    writeFileSync(join(repoDir, 'file.txt'), 'v2-dirty\n', 'utf8')

    const inspected = await inspectWorktree(repoDir)
    expect(inspected.isWorktree).toBe(true)
    expect(inspected.dirtyFiles.length).toBeGreaterThan(0)
    expect(inspected.unpushedCommits).toBeGreaterThan(0)

    await startTestDaemon(dshHome)
    const client = new BgSupervisorClient({ dshHome })
    const session = await client.spawn({
      profile: 'headless',
      args: [],
      cwd: repoDir,
      worktreePath: repoDir,
      command: process.execPath,
      commandArgs: ['-e', 'process.exit(0)'],
    })
    await until(async () => {
      const list = await client.list()
      return list[0]?.status === 'exited' ? list[0] : undefined
    })

    // Step 1: blocked by dirty files
    await expect(client.remove(session.id)).rejects.toMatchObject({
      name: BgSupervisorRpcError.name,
      code: 'WORKTREE_DIRTY',
    })
    // Step 2: still blocked by unpushed commits even with forceRemoveWorktree
    await expect(client.remove(session.id, { forceRemoveWorktree: true })).rejects.toMatchObject({
      name: BgSupervisorRpcError.name,
      code: 'WORKTREE_UNPUSHED',
    })
    // Both flags confirmed -> removal succeeds
    expect(await client.remove(session.id, { forceRemoveWorktree: true, discardUnpushed: true })).toBe(session.id)
  })

  it('formats CLI table and handles agents/logs/rm commands cleanly without running daemon', async () => {
    const dshHome = makeTempDir('dsh-bg-cli-')
    const store = new BgSessionStore(dshHome)
    const now = Date.now()
    store.writeState({
      id: 'deadbeef',
      profile: 'headless',
      args: ['run tests'],
      patches: [],
      cwd: dshHome,
      status: 'exited',
      createdAt: now - 125_000,
      updatedAt: now,
      exitedAt: now,
      exitCode: 0,
      logPath: store.logPath('deadbeef'),
      summary: 'run tests',
      spawnCount: 1,
    })
    writeFileSync(store.logPath('deadbeef'), 'line 1\nline 2\n', 'utf8')

    expect(formatAgentsTable(store.listStates(false), now)).toContain('deadbeef')

    let out = ''
    let err = ''
    const io = {
      dshHome,
      cwd: () => dshHome,
      stdout: (text: string) => { out += text },
      stderr: (text: string) => { err += text },
    }

    expect(await runBgCliCommand({ subcommand: 'agents', args: ['--json'] }, io)).toBe(0)
    expect(JSON.parse(out)).toHaveLength(1)

    out = ''
    expect(await runBgCliCommand({ subcommand: 'logs', args: ['dead', '--lines', '1'] }, io)).toBe(0)
    expect(out.trim()).toBe('line 2')

    out = ''
    expect(await runBgCliCommand({ subcommand: 'rm', args: ['dead'] }, io)).toBe(0)
    expect(out).toContain('Removed background session deadbeef')
    expect(err).toBe('')
  })
})
