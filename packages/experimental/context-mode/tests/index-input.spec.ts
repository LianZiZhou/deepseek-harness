/** 用独立的真实项目验证路径索引的读取范围和中断行为。 */
import { execFile } from 'node:child_process'
import { link, mkdir, mkdtemp, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, onTestFinished } from 'vitest'
import { indexInput } from '../src/index-input.ts'
import type { ProjectAccess } from '../src/project-access.ts'

async function project() {
  const base = await mkdtemp(join(tmpdir(), 'ctx-input-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const canonical = await realpath(base)
  const root = join(canonical, 'project')
  const outside = join(canonical, 'outside')
  await mkdir(root)
  await mkdir(outside)
  const { dev, ino } = await stat(root)
  const access: ProjectAccess = { root, directory: root, file: root, dev, ino, excludedRoots: [] }
  const stop = new AbortController()
  function read(file: string, limit = 4096, excludedRoots: string[] = []) {
    return indexInput({ ...access, file, excludedRoots }, limit, stop.signal)
  }
  return { root, outside, read, stop }
}

const supported = process.platform === 'darwin' || process.platform === 'linux'

it.skipIf(supported)('refuses path indexing without secure file opens', async () => {
  const { root, read } = await project()
  await expect(read(root)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_UNAVAILABLE' })
})

describe.runIf(supported)('project index input', () => {
  it('returns an explicit file unchanged at its exact UTF-8 byte limit', async () => {
    const { root, read } = await project()
    const file = join(root, 'note.txt')
    await writeFile(file, '猫!')
    expect(await read(file, 4)).toBe('猫!')
    await expect(read(file, 3)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_LIMIT' })
    const text = await read(root)
    expect(text).toContain('note.txt')
    expect(text).toContain('猫!')
    expect(await read(root, Buffer.byteLength(text))).toBe(text)
    await expect(read(root, Buffer.byteLength(text) - 1)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_LIMIT' })
  })

  it('bounds the total input including ignore rules and skipped binary data', async () => {
    const { root, read } = await project()
    await writeFile(join(root, 'note'), 'text')
    await writeFile(join(root, 'bin'), Buffer.from([0, 1, 2]))
    await writeFile(join(root, '.gitignore'), '*.log\n')
    const content = await read(root)
    const bytes = Buffer.byteLength(content) + 3 + 6
    expect(await read(root, bytes)).toBe(content)
    await expect(read(root, bytes - 1)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_LIMIT' })
  })

  it('applies nested ignore rules to their subtree, including negations and directory-only matches', async () => {
    const { root, read } = await project()
    const sub = join(root, 'sub')
    await mkdir(join(sub, 'build'), { recursive: true })
    await writeFile(join(root, '.gitignore'), '*.log\nbuild/\n')
    await writeFile(join(sub, '.gitignore'), '!keep.log\n/private.txt\n')
    await writeFile(join(root, 'private.txt'), 'top level')
    await writeFile(join(sub, 'private.txt'), 'hidden by child')
    await writeFile(join(sub, 'other.log'), 'hidden by parent')
    await writeFile(join(sub, 'keep.log'), 'included again')
    await writeFile(join(sub, 'build', 'a'), 'hidden directory')
    const text = await read(root)
    expect(text).toContain('top level')
    expect(text).toContain('sub/keep.log')
    expect(text).toContain('included again')
    expect(text).not.toContain('hidden')
    expect(await read(sub)).toBe('## keep.log\nincluded again')
    await expect(read(join(sub, 'build'))).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_EMPTY' })
    expect(await read(join(sub, 'other.log'))).toBe('hidden by parent')
  })

  it('does not index nested projects, storage, Git metadata or dependencies, even as explicit targets', async () => {
    const { root, read } = await project()
    const excluded = [join(root, 'other'), join(root, 'store')]
    await writeFile(join(root, 'other-note'), 'visible')
    for (const path of [...excluded, join(root, '.git'), join(root, 'node_modules')]) {
      await mkdir(path)
      const file = join(path, 'private')
      await writeFile(file, 'confidential')
      await expect(read(file, 4096, excluded)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_PATH' })
    }
    const text = await read(root, 4096, excluded)
    expect(text).toContain('visible')
    expect(text).not.toContain('confidential')
  })

  it('skips links, invalid UTF-8 and binary entries, and refuses unsafe direct paths', async () => {
    const { root, outside, read } = await project()
    await writeFile(join(root, 'ok'), 'safe')
    const privateFile = join(outside, 'private')
    await writeFile(privateFile, 'confidential')
    await symlink(outside, join(root, 'alias'))
    await symlink(privateFile, join(root, '.gitignore'))
    await symlink(join(root, 'ok'), join(root, 'internal'))
    await link(privateFile, join(root, 'hard'))
    await writeFile(join(root, 'invalid'), Buffer.from([255]))
    await writeFile(join(root, 'binary'), 'confidential\0')
    const text = await read(root)
    expect(text).toContain('safe')
    expect(text).not.toMatch(/confidential|internal|invalid|binary|alias/)
    for (const file of [privateFile, join(root, 'alias', 'private'), join(root, '.gitignore'), join(root, 'hard')]) {
      await expect(read(file)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_PATH' })
    }
  })

  it('skips a named pipe without opening it and rejects a direct request for it', async () => {
    const { root, read } = await project()
    const pipe = join(root, 'pipe')
    await promisify(execFile)('mkfifo', [pipe])
    await writeFile(join(root, 'note'), 'ordinary')
    expect(await read(root)).toContain('ordinary')
    await expect(read(pipe)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_PATH' })
  })

  it('rejects a replaced project and a symlink substituted for a previously real parent', async () => {
    const { root, outside, read } = await project()
    const parent = join(root, 'docs')
    await mkdir(parent)
    const file = join(parent, 'note')
    await writeFile(file, 'local')
    await writeFile(join(outside, 'note'), 'other')
    expect(await read(file)).toBe('local')
    await rename(parent, join(root, 'original'))
    await symlink(outside, parent)
    await expect(read(file)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_PATH' })
    await rename(root, join(outside, 'old-project'))
    await writeFile(root, 'replacement file')
    await expect(read(root)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_PATH' })
    await rename(root, join(outside, 'replaced'))
    await mkdir(root)
    await writeFile(join(root, 'replacement'), 'other')
    await expect(read(root)).rejects.toMatchObject({ code: 'CONTEXT_MODE_INDEX_PATH' })
  })

  it('propagates cancellation before and during traversal instead of returning partial input', async () => {
    const { root, read, stop } = await project()
    await writeFile(join(root, 'note'), 'hello')
    const pending = read(root)
    stop.abort()
    await expect(pending).rejects.toBe(stop.signal.reason)
    await expect(read(root)).rejects.toBe(stop.signal.reason)
  })
})
