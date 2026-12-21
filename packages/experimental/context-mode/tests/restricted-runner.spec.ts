/** 使用独立临时项目验证本机读权限、输出预算和进程回收。 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { afterEach, describe, expect, it } from 'vitest'
import { runRestricted, type RestrictedRunSpec } from '../src/restricted-runner.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function grant(root: string) {
  const { dev, ino } = await stat(root)
  return { root, dev, ino }
}

async function projects(runtime = LocalSubprocessRuntime) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'ctx-projects-')))
  cleanups.push(() => rm(base, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(runtime)
  const cwd = join(base, 'ours')
  const peer = join(base, 'peer')
  const other = join(base, 'ours-extra')
  for (const [root, content] of [[cwd, 'local'], [peer, 'member'], [other, 'private']] as const) {
    await mkdir(root)
    await writeFile(join(root, 'value'), content)
  }
  await symlink(other, join(cwd, 'link'))
  const roots = await Promise.all([cwd, peer].map(grant))
  const run = (code: string, options: Partial<RestrictedRunSpec> = {}) => runRestricted(ctx.subprocess, {
    language: 'shell', code, cwd, roots, signal: new AbortController().signal,
    timeoutMs: 10_000, maxOutputBytes: 4096, graceMs: 200, ...options,
  })
  return { cwd, peer, other, run }
}

it('rejects unsupported languages instead of falling back to a shell', async () => {
  const { run } = await projects()
  await expect(run('echo open', { language: 'unknown' })).rejects.toMatchObject({ code: 'CONTEXT_MODE_RESTRICTED_UNAVAILABLE' })
})

it.skipIf(process.platform === 'darwin')('refuses execution without a supported OS sandbox', async () => {
  const { run } = await projects()
  await expect(run('echo open')).rejects.toMatchObject({ code: 'CONTEXT_MODE_RESTRICTED_UNAVAILABLE' })
})

describe.runIf(process.platform === 'darwin')('macOS restricted execution', () => {
  it('reads only this call’s projects, including CTX_FILE, and returns both streams and status', async () => {
    const { run, cwd, peer } = await projects()
    await expect(run('cat value "$CTX_FILE"; printf diagnostic >&2; exit 3', { file: join(peer, 'value') }))
      .resolves.toEqual({ stdout: 'localmember', stderr: 'diagnostic', exitCode: 3 })
    await expect(run('cat ../peer/value', { roots: [await grant(cwd)] })).resolves.toMatchObject({ stdout: '', exitCode: 1 })
  })

  it.each([
    'cd ../ours-extra && cat value',
    'part=extra; cat ../ours-"$part"/value',
    'cat link/value',
    "/bin/sh -c 'cat ../ours-extra/value'",
  ])('denies unapproved reads through %s', async (code) => {
    const { run } = await projects()
    const result = await run(code)
    expect(result.exitCode).not.toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('Operation not permitted')
  })

  it('keeps nested projects and their symlinks private inside approved roots', async () => {
    const { run, cwd } = await projects()
    const nested = join(cwd, 'private')
    await mkdir(nested)
    await writeFile(join(nested, 'value'), 'nested')
    await symlink(nested, join(cwd, 'alias'))
    const options = { excludedRoots: [nested] }
    await expect(run('cat value private/value alias/value', options)).resolves.toMatchObject({ stdout: 'local', exitCode: 1 })
    await expect(run('cat value', { ...options, cwd: nested })).rejects.toMatchObject({ code: 'CONTEXT_MODE_RESTRICTED_PATH' })
    await expect(run('cat private/value')).resolves.toMatchObject({ stdout: 'nested', exitCode: 0 })
  })

  it('does not grant a new directory occupying the same authorized path', async () => {
    const { run, cwd } = await projects()
    await rename(cwd, `${cwd}-saved`)
    await mkdir(cwd)
    await writeFile(join(cwd, 'value'), 'replacement')
    await expect(run('cat value')).rejects.toMatchObject({ code: 'CONTEXT_MODE_RESTRICTED_PATH' })
  })

  it('rejects out-of-scope cwd, file and redirected approved roots before execution', async () => {
    const { run, cwd, other } = await projects()
    const roots = [await grant(cwd), await grant(join(cwd, 'link'))]
    for (const options of [{ cwd: other }, { file: 'link/value' }, { roots }]) {
      await expect(run('echo unexpected', options)).rejects.toMatchObject({ code: 'CONTEXT_MODE_RESTRICTED_PATH' })
    }
  })

  it('treats quotes, newlines and profile syntax in directory names as data', async () => {
    const { run, cwd } = await projects()
    const root = join(cwd, 'test") (allow default) ;\nquoted')
    await mkdir(root)
    await writeFile(join(root, 'value'), 'quoted')
    await expect(run('cat value ../value', { cwd: root, roots: [await grant(root)] })).resolves.toMatchObject({ stdout: 'quoted', exitCode: 1 })
  })

  it('denies writes and never forwards the host environment', async () => {
    const { run, cwd } = await projects()
    const result = await run('printf "%s" "$VITEST$USER$CTX_FILE"; printf changed >value')
    expect(result.stdout).toBe('')
    expect(result.exitCode).not.toBe(0)
    expect(await readFile(join(cwd, 'value'), 'utf8')).toBe('local')
  })

  it.each([
    ['javascript', "const fs = require('node:fs'); console.log(fs.readFileSync(process.env.CTX_FILE, 'utf8'))"],
    ['typescript', "import { readFileSync } from 'node:fs'; const path: string = process.env.CTX_FILE; console.log(readFileSync(path, 'utf8'))"],
  ])('runs %s against a scoped file', async (language, code) => {
    const { run } = await projects()
    await expect(run(code, { language, file: 'value' })).resolves.toMatchObject({ stdout: 'local\n', exitCode: 0 })
  })

  it('denies network sockets', async () => {
    const { run } = await projects()
    const result = await run("require('node:net').connect(0, '127.0.0.1')", { language: 'javascript' })
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('EPERM')
  })

  it.runIf(existsSync('/Library/Developer/CommandLineTools/usr/bin/python3')
    || existsSync('/Applications/Xcode.app/Contents/Developer/usr/bin/python3'))('runs isolated Python', async () => {
    const { run } = await projects()
    const code = "import os; print(open(os.environ['CTX_FILE']).read()); open('link/value')"
    const result = await run(code, { language: 'python', file: 'value' })
    expect(result.stdout).toBe('local\n')
    expect(result.stderr).toContain('PermissionError')
    expect(result.exitCode).not.toBe(0)
  })

  it('counts both streams in bytes and stops an overproducing process', async () => {
    const { run } = await projects()
    await expect(run('printf 中; printf x >&2', { maxOutputBytes: 4 })).resolves.toEqual({ stdout: '中', stderr: 'x', exitCode: 0 })
    await expect(run('printf 中; printf x >&2', { maxOutputBytes: 3 })).rejects.toMatchObject({ code: 'CONTEXT_MODE_RESTRICTED_OUTPUT' })
    await expect(run('yes', { maxOutputBytes: 1 })).rejects.toMatchObject({ code: 'CONTEXT_MODE_RESTRICTED_OUTPUT' })
    await expect(run("printf '\\377'", { maxOutputBytes: 1 })).rejects.toMatchObject({ code: 'CONTEXT_MODE_RESTRICTED_OUTPUT' })
  })

  it('waits for the running child to stop before reporting cancellation', async () => {
    const stop = new AbortController()
    const reason = new Error('cancelled')
    let pid = 0
    class ObservedRuntime extends LocalSubprocessRuntime {
      override spawn(spec: SubprocessSpawnSpec) {
        const handle = super.spawn(spec)
        handle.stdout?.once('data', (data: Buffer) => {
          pid = Number(data.toString())
          stop.abort(reason)
        })
        return handle
      }
    }
    const { run } = await projects(ObservedRuntime)
    await expect(run('sleep 60 & echo $!; wait', { signal: stop.signal })).rejects.toBe(reason)
    expect(pid).toBeGreaterThan(0)
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
  })

  it('terminates the process group on timeout', async () => {
    const { run } = await projects()
    await expect(run('sleep 60 & wait', { timeoutMs: 200 })).rejects.toMatchObject({ code: 'CONTEXT_MODE_RESTRICTED_TIMEOUT' })
  })
})
