import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { describe, expect, it, vi } from 'vitest'
import { ApiSessionAgentController } from '../src/agent.ts'
import { SessionCommandController } from '../src/commands.ts'
import { revisionDiff, revisionNotice, type MessageEditSource } from '../src/message-edit.ts'
import {
  MemorySessionDataService, unsupportedModel, createInboxStub, createLiveSession, registerTestAgent,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { installSessionReadTestServices } from './test-remote.ts'

async function editHarness(): Promise<{
  ctx: Context
  controller: SessionCommandController
  agent: Agent
  sent: UserMessage
  injected: UserMessage[]
  wake: ReturnType<typeof vi.fn>
}> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(TypertRegistry)
  await installSessionReadTestServices(ctx)
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('edit-session'), meta: { cwd: '/workspace' } })
  const sent = createUserMessage({ content: [{ type: 'text', text: 'Write the report in English please' }], source: { kind: 'user' } })
  session.append('user/message', sent, { surfaceOp: 'append' })
  const inbox = createInboxStub()
  const injected: UserMessage[] = []
  const wake = vi.fn()
  const agent = {
    id: session.id,
    options: { provider: 'fixture', model: 'fixture-model' },
    whenIdle: vi.fn(() => Promise.resolve()),
    runMaintenance: async () => { throw new Error('unexpected maintenance') },
    send: vi.fn(),
    inject: vi.fn(),
    session,
    model: unsupportedModel(),
    inbox,
    status: 'idle',
    ctx,
    steer: vi.fn((message: UserMessage) => {
      injected.push(message)
      inbox.append('next-step', message)
    }),
    followup: wake,
    wake: vi.fn(),
    cancel: vi.fn(),
  } satisfies Agent
  await registerTestAgent(ctx, agent)
  const agents = new ApiSessionAgentController(ctx)
  vi.spyOn(agents, 'resolveAgent').mockImplementation(id => Promise.resolve(id === agent.id
    ? { agent }
    : { error: new RemoteError('session/not-found', 'missing', { sessionId: id }) }))
  return { ctx, controller: new SessionCommandController(ctx, agents, '/workspace'), agent, sent, injected, wake }
}

describe('sent message revision', () => {
  it('steers with a timed word-diff notice instead of queueing a new turn message', async () => {
    const { ctx, controller, agent, sent, injected, wake } = await editHarness()
    try {
      await controller.editMessage({ sessionId: agent.id, messageId: sent.id, text: 'Write the report in Chinese please' })
      expect(wake).not.toHaveBeenCalled()
      expect(injected).toHaveLength(1)
      const notice = injected[0]
      const text = notice?.content[0]?.type === 'text' ? notice.content[0].text : ''
      expect(text).toMatch(/edited one of their earlier messages at \d{4}-\d{2}-\d{2}T/u)
      expect(text).toContain('[-English-]{+Chinese+}')
      expect(notice?.source).toMatchObject({
        kind: 'message-edit', form: 'notice', messageId: sent.id, text: 'Write the report in Chinese please',
      })
    } finally { await ctx.fiber.dispose() }
  })

  it('diffs a second revision against the first one', async () => {
    const { ctx, controller, agent, sent, injected } = await editHarness()
    try {
      await controller.editMessage({ sessionId: agent.id, messageId: sent.id, text: 'Write the report in Chinese please' })
      await controller.editMessage({ sessionId: agent.id, messageId: sent.id, text: 'Write the report in Chinese now' })
      const second = injected[1]
      const text = second?.content[0]?.type === 'text' ? second.content[0].text : ''
      expect(text).toContain('[-please-]{+now+}')
      expect(text).not.toContain('English')
    } finally { await ctx.fiber.dispose() }
  })

  it('refuses unknown, unchanged, and blank revisions', async () => {
    const { ctx, controller, agent, sent, injected } = await editHarness()
    try {
      await expect(controller.editMessage({ sessionId: agent.id, messageId: brandString<MessageId>('missing'), text: 'x' }))
        .rejects.toMatchObject({ code: 'session/edit-invalid', details: { reason: 'not-found' } })
      await expect(controller.editMessage({ sessionId: agent.id, messageId: sent.id, text: 'Write the report in English please' }))
        .rejects.toMatchObject({ code: 'session/edit-invalid', details: { reason: 'unchanged' } })
      await expect(controller.editMessage({ sessionId: agent.id, messageId: sent.id, text: ' \n' }))
        .rejects.toMatchObject({ code: 'session/edit-invalid', details: { reason: 'empty' } })
      expect(injected).toEqual([])
    } finally { await ctx.fiber.dispose() }
  })
})

describe('revision notice text', () => {
  it('sends the whole revised text when the diff would be longer', () => {
    const notice = revisionNotice(brandString<MessageId>('m'), 'hello there', 'completely different words', new Date(0))
    const text = notice.content[0]?.type === 'text' ? notice.content[0].text : ''
    expect(text).toContain('1970-01-01T00:00:00.000Z')
    expect(text).toContain('Revised message:\ncompletely different words')
    expect((notice.source as MessageEditSource).summary).toBe('Edited message: completely different words')
  })

  it('splits CJK words and elides long unchanged runs', () => {
    expect(revisionDiff('请用英文写一份报告', '请用中文写一份报告').text).toContain('{+中文+}')
    const long = 'a'.repeat(200)
    const diff = revisionDiff(`${long} old ${long}`, `${long} new ${long}`)
    expect(diff.text.length).toBeLessThan(120)
    expect(diff.text).toContain('[-old-]{+new+}')
  })
})
