import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { otherInstallationUsers } from '../src/installer-busy.ts'

const executable = 'C:\\程序\\DeepSeek Harness.exe'

describe('asking Restart Manager who uses the installed application', () => {
  let runtimeRoot: string
  const calls = () => readFileSync(join(runtimeRoot, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as unknown[])

  /** 替代 koffi 的模块让真实查询脚本在任何平台运行，并记录它对 Restart Manager 的调用。 */
  function restartManager(answer: { users?: number[]; failure?: string; growing?: boolean }) {
    const directory = join(runtimeRoot, 'node_modules', 'koffi')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'index.js'), `
const { appendFileSync } = require('node:fs')
const { users = [], failure, growing } = ${JSON.stringify(answer)}
const log = (...call) => appendFileSync(${JSON.stringify(join(runtimeRoot, 'calls'))}, JSON.stringify(call) + '\\n')
const api = {
  RmStartSession(session) { session[0] = 7; return 0 },
  RmRegisterResources(session, files, names) { log('register', session, names); return 0 },
  RmGetList(session, needed, count, processes) {
    log('list', session, count[0])
    needed[0] = growing ? count[0] + 1 : users.length
    if (needed[0] > count[0]) return 234
    users.forEach((pid, index) => processes.writeUInt32LE(pid, index * 668))
    count[0] = users.length
    return 0
  },
  RmEndSession(session) { log('end', session); return 0 },
}
exports.load = library => {
  log('load', library)
  return { func(signature) {
    const name = /Rm\\w+/.exec(signature)[0]
    return (...args) => name === failure ? 5 : api[name](...args)
  } }
}`)
  }
  const query = (own: () => readonly number[] = () => []) =>
    otherInstallationUsers({ execPath: process.execPath, runtimeRoot }, executable, own)

  beforeEach(() => {
    runtimeRoot = mkdtempSync(join(tmpdir(), 'dsh-installer-busy-'))
    vi.stubEnv('SystemRoot', 'C:\\Windows')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(runtimeRoot, { recursive: true, force: true, maxRetries: 5 })
  })

  it('registers only the application executable and reports the processes it does not own', async () => {
    restartManager({ users: [process.pid, 101, 102, 103] })
    const own = vi.fn<() => number[]>().mockReturnValueOnce([101]).mockReturnValueOnce([102])
    await expect(query(own)).resolves.toEqual([103])
    expect(calls()).toEqual([
      ['load', 'C:\\Windows\\System32\\rstrtmgr.dll'], ['register', 7, [executable]], ['list', 7, 64], ['end', 7],
    ])
  })

  it('finds no other user when only the application itself runs', async () => {
    restartManager({ users: [process.pid] })
    await expect(query()).resolves.toEqual([])
  })

  it('retries with a larger buffer when more processes use the application', async () => {
    const users = [process.pid, ...Array.from({ length: 80 }, (_, index) => 1_000_000 + index)]
    restartManager({ users })
    await expect(query()).resolves.toEqual(users.slice(1))
    expect(calls().filter(([name]) => name === 'list')).toEqual([['list', 7, 64], ['list', 7, 97]])
  })

  it.each(['RmStartSession', 'RmRegisterResources', 'RmGetList'])('rejects when %s fails', async (failure) => {
    restartManager({ users: [process.pid], failure })
    await expect(query()).rejects.toThrow(`${failure} failed with 5`)
    expect(calls().some(([name]) => name === 'end')).toBe(failure !== 'RmStartSession')
  })

  it('rejects when the process list never fits', async () => {
    restartManager({ growing: true })
    await expect(query()).rejects.toThrow('RmGetList failed with 234')
    expect(calls().at(-1)).toEqual(['end', 7])
  })

  it('rejects an answer that omits the running application', async () => {
    restartManager({ users: [] })
    await expect(query()).rejects.toMatchObject({ code: 'DESKTOP_INSTALLATION_USAGE_INCOMPLETE' })
  })

  it('rejects when the runtime cannot load the native library', async () => {
    await expect(query()).rejects.toThrow('koffi')
  })
})

it.skipIf(process.platform !== 'win32')('sees a real process of the executable until it exits', async () => {
  const query = () => otherInstallationUsers({ execPath: process.execPath, runtimeRoot: join(import.meta.dirname, '..') }, process.execPath, () => [])
  const child = spawn(process.execPath, ['-e', "process.stdout.write('ready'); process.stdin.resume()"], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const exited = once(child, 'exit')
  try {
    await once(child.stdout, 'data')
    await expect(query()).resolves.toContain(child.pid)
  } finally {
    child.stdin.end()
    await exited
  }
  await expect(query()).resolves.not.toContain(child.pid)
}, 60_000)
