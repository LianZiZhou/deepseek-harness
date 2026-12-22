import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import CapabilityLibrary from '../src/index.ts'
import { checkSkillCheckout, updateSkillCheckout } from '../src/skill-updates.ts'
import { cloneSkill, commitSkill, git } from './helpers/git-fixture.ts'

const dirs: string[] = []
const options = { timeoutMs: 30_000, signal: new AbortController().signal }

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-skill-updates-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('Skill checkout updates', () => {
  it('reports an upstream commit and fast-forwards a clean checkout to it', async () => {
    const base = await tempDir()
    const checkout = join(base, 'skill')
    const { upstream } = await cloneSkill(base, checkout, 'skill')
    await expect(checkSkillCheckout(checkout, options)).resolves.toEqual({ state: 'up-to-date' })

    await commitSkill(upstream, 'second', 'skill')
    await git(upstream, 'push', '-q', 'origin', 'main')
    await expect(checkSkillCheckout(checkout, options)).resolves.toEqual({ state: 'update-available' })

    await expect(updateSkillCheckout(checkout, options)).resolves.toBeUndefined()
    expect(await readFile(join(checkout, 'SKILL.md'), 'utf8')).toContain('second')
    await expect(checkSkillCheckout(checkout, options)).resolves.toEqual({ state: 'up-to-date' })
  })

  it('leaves a checkout with local changes untouched', async () => {
    const base = await tempDir()
    const checkout = join(base, 'skill')
    const { upstream } = await cloneSkill(base, checkout, 'skill')
    await commitSkill(upstream, 'second', 'skill')
    await git(upstream, 'push', '-q', 'origin', 'main')
    await writeFile(join(checkout, 'notes.txt'), 'mine\n')

    await expect(checkSkillCheckout(checkout, options)).resolves.toEqual({ state: 'local-changes' })
    await expect(updateSkillCheckout(checkout, options)).resolves.toEqual({ state: 'local-changes' })
    expect(await readFile(join(checkout, 'SKILL.md'), 'utf8')).toContain('first')
    expect(await readFile(join(checkout, 'notes.txt'), 'utf8')).toBe('mine\n')
  })

  it('protects ignored and untracked files even if git status normally hides them', async () => {
    const base = await tempDir()
    const checkout = join(base, 'skill')
    await cloneSkill(base, checkout, 'skill')
    await git(checkout, 'config', 'status.showUntrackedFiles', 'no')
    await writeFile(join(checkout, 'notes.txt'), 'mine')
    await expect(checkSkillCheckout(checkout, options)).resolves.toEqual({ state: 'local-changes' })
    await writeFile(join(checkout, '.git', 'info', 'exclude'), 'notes.txt\n')
    await expect(updateSkillCheckout(checkout, options)).resolves.toEqual({ state: 'local-changes' })
    expect(await readFile(join(checkout, 'notes.txt'), 'utf8')).toBe('mine')
  })

  it('treats local commits as current and refuses to merge a diverged checkout', async () => {
    const base = await tempDir()
    const checkout = join(base, 'skill')
    const { upstream } = await cloneSkill(base, checkout, 'skill')
    await commitSkill(checkout, 'local', 'skill')
    await expect(checkSkillCheckout(checkout, options)).resolves.toEqual({ state: 'up-to-date' })

    await commitSkill(upstream, 'second', 'skill')
    await git(upstream, 'push', '-q', 'origin', 'main')
    await expect(checkSkillCheckout(checkout, options)).resolves.toEqual({ state: 'update-available' })
    const pulled = await updateSkillCheckout(checkout, options)
    expect(pulled?.state === 'failed' ? pulled.message : pulled).toMatch(/^git pull exited/)
    expect(await readFile(join(checkout, 'SKILL.md'), 'utf8')).toContain('local')
  })

  it('reports checkouts it cannot update without contacting a remote', async () => {
    const base = await tempDir()
    const checkout = join(base, 'skill')
    await cloneSkill(base, checkout, 'skill')
    await git(checkout, 'checkout', '-q', '--detach')
    await expect(checkSkillCheckout(checkout, options)).resolves.toEqual({ state: 'not-updatable', reason: 'detached' })

    const local = join(base, 'local')
    await mkdir(local)
    await git(local, 'init', '-q', '-b', 'main')
    await commitSkill(local, 'first', 'local')
    await expect(checkSkillCheckout(local, options)).resolves.toEqual({ state: 'not-updatable', reason: 'no-upstream' })

    const plain = join(base, 'plain')
    await mkdir(plain)
    await expect(checkSkillCheckout(plain, options)).resolves.toEqual({ state: 'not-updatable', reason: 'not-checkout' })
  })

  it('reports an unreachable remote as a failed check', async () => {
    const base = await tempDir()
    const checkout = join(base, 'skill')
    const { remote } = await cloneSkill(base, checkout, 'skill')
    await rm(remote, { recursive: true })
    const checked = await checkSkillCheckout(checkout, options)
    expect(checked.state === 'failed' ? checked.message : checked).toMatch(/^git ls-remote exited/)
  })

  it('rejects git command deadlines and concurrency outside their bounds', () => {
    const config = { skillDiscovery: { enabled: false, customSkillDirs: [], watch: false } }
    expect(CapabilityLibrary.Config(config).skillUpdates).toEqual({ timeoutMs: 30_000, concurrency: 4, autoHours: 12 })
    expect(() => CapabilityLibrary.Config({ ...config, skillUpdates: { timeoutMs: 999, concurrency: 4, autoHours: 12 } })).toThrow()
    expect(() => CapabilityLibrary.Config({ ...config, skillUpdates: { timeoutMs: 30_000, concurrency: 0, autoHours: 12 } })).toThrow()
  })
})
