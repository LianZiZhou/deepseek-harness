import { describe, expect, it } from 'vitest'
import { looksLikeServerConfig, serverConfigText } from '../src/client/library-mcp-config.ts'

describe('MCP server configuration as text', () => {
  it.each([
    '{"mcpServers":{"docs":{"url":"https://docs.example.com/mcp"}}}',
    '[mcp_servers.docs]\nurl = "https://docs.example.com/mcp"',
    '"docs": { "command": "npx", "args": ["docs"] }',
  ])('takes %j for servers', (text) => { expect(looksLikeServerConfig(text)).toBe(true) })

  it.each(['https://docs.example.com/mcp', 'the command: npx docs', '{"name":"docs"}'])('leaves %j alone', (text) => {
    expect(looksLikeServerConfig(text)).toBe(false)
  })

  it('writes each server under its name with a variable in place of a stored secret', () => {
    const text = serverConfigText([
      { name: 'db', entry: { transport: 'stdio', command: 'npx', args: ['db'], env: { MODE: 'read', TOKEN: '${credential:db_token}' }, cwd: '/work' } },
      { name: 'docs', entry: { transport: 'streamable-http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer ${credential:docs_token}' } } },
    ])
    expect(text).not.toContain('credential:')
    expect(JSON.parse(text)).toMatchObject({ mcpServers: {
      db: { command: 'npx', args: ['db'], env: { MODE: 'read' }, cwd: '/work' },
      docs: { type: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: expect.stringMatching(/^Bearer \$\{\w+\}$/) as string } },
    } })
  })
})
