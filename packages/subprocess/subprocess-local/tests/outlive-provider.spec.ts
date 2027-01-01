import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { SubprocessHandle, SubprocessTerminalHandle } from '@deepseek-ai/dsh-subprocess'
import { afterEach, describe, expect, it, vi } from 'vitest'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

async function boot() {
  const before = new Set(process.listeners('exit'))
  const ctx = new Context()
  const fiber = ctx.use(LocalSubprocessRuntime)
  await fiber
  cleanups.push(() => fiber.dispose())
  const exitHook = process.listeners('exit').find(listener => !before.has(listener))!
  cleanups.push(async () => { process.off('exit', exitHook) })
  const hooked = (): boolean => process.listeners('exit').includes(exitHook)
  return { subprocess: ctx.subprocess, fiber, hooked }
}

/**
 * Wait for a target or its cleanup. On Linux each target starts through systemd-run and a runner process,
 * which alone can exceed the 1 s default of `vi.waitFor` on a loaded CI host.
 */
function eventually(assertion: () => void): Promise<void> {
  return vi.waitFor(assertion, { timeout: 20_000 })
}

function running(pid: number): boolean {
  try { process.kill(pid, 0); return true }
  catch (_noSuchProcess) { return false }
}

/** A program that answers a line on stdin and ends with it. */
const ECHO = ['-e', "process.stdin.on('data', d => process.stdout.write('got ' + d)); process.stdout.write('pid ' + process.pid + '\\n')"]

async function pidOf(handle: SubprocessHandle): Promise<number> {
  const read = (): string => handle.collected.stdout!.readFrom(0).text
  await eventually(() => { expect(read()).toMatch(/pid \d+\n/) })
  return Number(/pid (\d+)/.exec(read())![1])
}

function program(subprocess: Context['subprocess']): SubprocessHandle {
  return subprocess.spawn({
    argv: [process.execPath, ...ECHO], cwd: process.cwd(), graceMs: 200,
    stdio: { stdin: 'pipe', stdout: { maxBytes: 65_536 }, stderr: { maxBytes: 65_536 } },
  })
}

function terminal(subprocess: Context['subprocess']): Promise<SubprocessTerminalHandle> {
  return subprocess.spawnTerminal({
    argv: ['/bin/sh'], cwd: process.cwd(), rows: 24, cols: 80, terminalType: 'dumb', graceMs: 200,
  })
}

describe.skipIf(process.platform === 'win32')('outliving the local provider', { timeout: 90_000 }, () => {
  it('leaves a taken-over program running and usable, and stops the others', async () => {
    const { subprocess, fiber, hooked } = await boot()
    const [kept, dropped] = [program(subprocess), program(subprocess)]
    const [keptPid, droppedPid] = [await pidOf(kept), await pidOf(dropped)]
    kept.outliveProvider!()
    kept.outliveProvider!()
    await fiber.dispose()
    expect([running(keptPid), running(droppedPid)]).toEqual([true, false])
    // The process still ends with this one until its caller has ended it.
    expect(hooked()).toBe(true)
    kept.stdin!.write('hello\n')
    await eventually(() => { expect(kept.collected.stdout!.readFrom(0).text).toContain('got hello') })
    kept.terminate()
    expect(await kept.done).toMatchObject({ signal: 'SIGTERM' })
    await eventually(() => { expect(hooked()).toBe(false) })
    expect(running(keptPid)).toBe(false)
  })

  it('leaves a taken-over terminal running and stops counting it as running', async () => {
    const { subprocess, fiber, hooked } = await boot()
    const kept = await terminal(subprocess)
    expect(subprocess.hasRunningTerminals!()).toBe(true)
    expect(subprocess.hasRunningTerminals!(new Set([kept.pid]))).toBe(false)
    let output = ''
    kept.output.on('data', (chunk: Buffer) => { output += chunk.toString() })
    kept.outliveProvider!()
    await fiber.dispose()
    expect(running(kept.pid)).toBe(true)
    await kept.write('echo $((40 + 2))\n')
    await eventually(() => { expect(output).toContain('42') })
    await kept.terminate()
    expect(running(kept.pid)).toBe(false)
    await eventually(() => { expect(hooked()).toBe(false) })
  })

  it('removes its exit hook at disposal when a taken-over program ended before', async () => {
    const { subprocess, fiber, hooked } = await boot()
    const kept = program(subprocess)
    await pidOf(kept)
    kept.outliveProvider!()
    kept.terminate()
    await kept.waitForExit()
    await fiber.dispose()
    expect(hooked()).toBe(false)
  })

  it('offers no takeover for a program with a control channel, which closes with the provider', async () => {
    const { subprocess } = await boot()
    const handle = subprocess.spawn({
      argv: [process.execPath, '-e', 'setTimeout(() => {}, 60_000)'], cwd: process.cwd(), graceMs: 200,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'inherit', control: 'pipe' },
    })
    expect(handle.outliveProvider).toBeUndefined()
    handle.terminate()
    await handle.done
  })
})
