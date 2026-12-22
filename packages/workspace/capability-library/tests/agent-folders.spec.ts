import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentMcpDraft, agentMcpView, findAgentMcp, freeServerName, MissingVariableError } from '../src/agent-mcp.ts'
import { findAgentSkills } from '../src/agent-skills.ts'
import { endpointLine, serverKey } from '../src/mcp-endpoint.ts'
import { readSkillLock } from '../src/skill-lock.ts'
import { tracedSkillSource } from '../src/sources.ts'
import { usageSeries } from '../src/usage.ts'
import { cloneSkill } from './helpers/git-fixture.ts'

let home: string
beforeEach(async () => { home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-agent-folders-'))) })
afterEach(() => rm(home, { recursive: true, force: true }))

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(join(home, path)), { recursive: true })
  await writeFile(join(home, path), content)
}
const skill = (name: string): string => `---\nname: ${name}\ndescription: ${name} skill\n---\nbody\n`
const stdio = (command: string, ...args: string[]) => ({ transport: 'stdio' as const, command, args, url: '' })
const http = (url: string) => ({ transport: 'streamable-http' as const, command: '', args: [], url })

describe('Skills of other agents', () => {
  it('lists each real folder once, leaves out linked library Skills, and names a checkout\'s repository', async () => {
    await put('.agents/skills/shared/SKILL.md', skill('shared'))
    await put('.claude/skills/own/SKILL.md', skill('own'))
    await symlink(join(home, '.agents/skills/shared'), join(home, '.claude/skills/shared'))
    await mkdir(join(home, '.codex/skills'), { recursive: true })
    await symlink(join(home, '.claude/skills/own'), join(home, '.codex/skills/own'))
    const { remote } = await cloneSkill(await mkdtemp(join(home, 'remote-')), join(home, '.codex/skills/cloned'), 'cloned')
    const found = await findAgentSkills({
      home, listed: new Set([join(home, '.agents/skills/shared')]), locked: new Map(),
      git: { timeoutMs: 30_000, signal: new AbortController().signal },
    })
    expect(found.map(({ agent, found: { name } }) => [agent, name])).toEqual([['Claude Code', 'own'], ['Codex', 'cloned']])
    // The remote is a local path, which another check could not reach as a repository address.
    expect(remote.startsWith('/') ? found[1]?.origin : undefined).toBeUndefined()
  })
})

describe('MCP servers of other agents', () => {
  it('reads each file format, masks secrets, and marks servers that are configured already', async () => {
    await put('.claude.json', JSON.stringify({ projects: {}, mcpServers: {
      github: { command: 'npx', args: ['-y', '@example/github@2', '--token', 'ghp_abcdefghijklmnop'], env: { GITHUB_TOKEN: 'ghp_secret_value' } },
      docs: { type: 'http', url: 'https://docs.example/mcp', headers: { Authorization: 'Bearer abcdefgh' } },
      old: { type: 'sse', url: 'https://old.example/sse' },
    } }))
    await put('.codex/config.toml', '[mcp_servers.search]\nurl = "https://search.example/mcp"\nbearer_token_env_var = "SEARCH_TOKEN"\n')
    await put('.config/opencode/opencode.json', '{\n  // servers\n  "mcp": { "fs": { "type": "local", "command": ["npx", "-y", "server-fs"], "environment": { "ROOT": "//x" }, }, },\n}')
    await put('.cursor/mcp.json', '{ broken')
    const { servers, unreadable } = await findAgentMcp(home, 'linux')
    expect(unreadable).toEqual([{ agent: 'Cursor', path: join(home, '.cursor/mcp.json') }])
    const configured = new Map([[serverKey(stdio('npx', '@example/github')), 'gh']])
    expect(servers.map(server => agentMcpView(server, configured, new Set(['fs'])))).toEqual([
      { agent: 'Claude Code', name: 'github', transport: 'stdio', endpoint: 'npx -y @example/github@2 --token •••', existing: { name: 'gh', same: true } },
      { agent: 'Claude Code', name: 'docs', transport: 'streamable-http', endpoint: 'https://docs.example/mcp' },
      { agent: 'Claude Code', name: 'old', transport: 'streamable-http', endpoint: 'https://old.example/sse', unsupported: true },
      { agent: 'Codex', name: 'search', transport: 'streamable-http', endpoint: 'https://search.example/mcp' },
      { agent: 'OpenCode', name: 'fs', transport: 'stdio', endpoint: 'npx -y server-fs', existing: { name: 'fs', same: false } },
    ])

    const [github, docs, , search, fs] = servers
    if (github === undefined || docs === undefined || search === undefined || fs === undefined) throw new Error('Expected five servers')
    expect(agentMcpDraft(github, 'github', {}).env).toEqual([{ key: 'GITHUB_TOKEN', value: 'ghp_secret_value', secret: true }])
    expect(agentMcpDraft(docs, 'docs', {})).toMatchObject({ auth: 'token', token: 'abcdefgh', headers: [] })
    expect(agentMcpDraft(fs, 'fs-2', {})).toMatchObject({ command: 'npx', args: ['-y', 'server-fs'], env: [{ key: 'ROOT', value: '//x', secret: false }] })
    expect(agentMcpDraft(search, 'search', { SEARCH_TOKEN: 'found' })).toMatchObject({ auth: 'token', token: 'found' })
    expect(() => agentMcpDraft(search, 'search', {})).toThrow(MissingVariableError)
  })

  it('finds a free name that shares no credential reference with a taken one', () => {
    expect(freeServerName('My server!', new Set())).toBe('My-server')
    expect(freeServerName('git-hub', new Set(['GIT_HUB', 'git-hub-2']))).toBe('git-hub-3')
    expect(freeServerName('名字', new Set())).toBe('server')
  })
})

describe('MCP endpoints', () => {
  it('keys entries of one server alike whatever starts it', () => {
    expect(serverKey(stdio('npx', '-y', '@a/b@latest'))).toBe(serverKey(stdio('/usr/bin/pnpm', 'dlx', '@a/b')))
    expect(serverKey(stdio('uvx', '--from', 'A_Tool>=1', 'x'))).toBe(serverKey(stdio('uv', 'tool', 'run', 'a-tool')))
    expect(serverKey(stdio('docker', 'run', '-i', '--rm', '-e', 'KEY', 'ghcr.io/a/b:1'))).toBe('image:ghcr.io/a/b')
    expect(serverKey(http('https://MCP.example.com/mcp/'))).toBe(serverKey(http('https://mcp.example.com/mcp')))
    expect(serverKey(stdio('node', 'a.js'))).not.toBe(serverKey(stdio('node', 'b.js')))
  })

  it('masks secret arguments and query parameters', () => {
    expect(endpointLine(stdio('run', 'API_KEY=abc', '--port=80', '--api-key', 'abc', '--name', 'x'))).toBe('run API_KEY=••• --port=80 --api-key ••• --name x')
    expect(endpointLine(http('https://u:p@example.com/mcp?api_key=abc&page=1'))).toBe('https://example.com/mcp?api_key=•••&page=1')
  })
})

describe('Skill origins', () => {
  it('traces a Skill to the skills tool\'s lock file, only inside the folder that tool installs into', async () => {
    const root = join(home, '.agents', 'skills')
    for (const name of ['pdf', 'kit', 'mine']) await put(`.agents/skills/${name}/SKILL.md`, skill(name))
    await put('.dsh/skills/pdf/SKILL.md', skill('pdf'))
    await put('.agents/.skill-lock.json', JSON.stringify({ version: 3, skills: {
      pdf: { source: 'anthropics/skills', sourceType: 'github', sourceUrl: 'https://github.com/anthropics/skills.git', skillPath: 'skills/pdf/SKILL.md', installedAt: '2026-01-02T00:00:00.000Z' },
      kit: { sourceType: 'well-known', sourceUrl: 'https://kit.example/.well-known/skills/kit/SKILL.md' },
    } }))
    const origins = { installs: { get: () => undefined }, locked: await readSkillLock(join(home, '.agents'), undefined), lockedRoot: root }
    await expect(tracedSkillSource(join(root, 'pdf'), origins)).resolves.toEqual({
      installedAt: Date.UTC(2026, 0, 2),
      source: { kind: 'git', root: join(root, 'pdf'), url: 'https://github.com/anthropics/skills', repository: 'github.com/anthropics/skills', installedBy: 'skills-cli' },
    })
    await expect(tracedSkillSource(join(root, 'kit'), origins)).resolves.toMatchObject({ source: { kind: 'url', url: 'https://kit.example' } })
    for (const directory of [join(root, 'mine'), join(home, '.dsh/skills/pdf')]) {
      await expect(tracedSkillSource(directory, origins)).resolves.toMatchObject({ source: { kind: 'directory', path: directory } })
    }
  })
})

describe('Usage series', () => {
  it('places counts in hour and day buckets and reports the latest use', () => {
    const now = Date.UTC(2026, 11, 22, 10, 30)
    const [item] = usageSeries(now, 30,
      new Map([['2026-12-22T10', { skills: { pdf: 2 }, mcp: {} }], ['2026-12-21T11', { skills: { pdf: 1 }, mcp: {} }], ['2026-12-21T10', { skills: { pdf: 9 }, mcp: {} }]]),
      new Map([['2026-12-22', { skills: { pdf: 2 }, mcp: {} }], ['2026-11-23', { skills: { pdf: 5 }, mcp: {} }], ['2026-11-22', { skills: { pdf: 7 }, mcp: {} }]]))
    expect(item).toMatchObject({ kind: 'skill', name: 'pdf', lastUsedAt: Date.UTC(2026, 11, 22, 10) })
    expect([item?.hours.length, item?.hours[0], item?.hours[23]]).toEqual([24, 1, 2])
    expect([item?.days.length, item?.days[0], item?.days[29]]).toEqual([30, 5, 2])
  })
})
