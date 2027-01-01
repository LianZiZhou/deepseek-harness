/** 同组委派使用真实会话、审批服务、工具执行器和收件箱。 */
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createTestAgent, checkpointRowsOf, MemorySessionDataService, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, restoreCheckpoint } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { executeDefinitionFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Approval, { type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { EnvironmentId, WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as plugin from '../src/index.ts'
import { delegationProjection } from '../src/projection.ts'

class Reply extends LlmAdapter {
  async * stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    request.signal?.throwIfAborted()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Finished review' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function workspace(name: string) {
  return {
    kind: 'workspace' as const, id: brandString<WorkspaceId>(name), title: name,
    defaultEnvironmentId: brandString<EnvironmentId>(`env-${name}`), path: `/projects/${name}`, sessionIds: new Array<SessionId>(),
  }
}

const args = { workspace_id: 'backend', request_id: 'api-1', title: 'API review', task: 'Review endpoints' }

async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.use(Approval)
  const loop = await mountAgentLoopTestHarness(ctx)
  const storage = ctx.on('session/flush', () => undefined)
  ctx.llm.registerAdapter(['fixture'], new Reply())
  const options = { provider: 'fixture', model: 'reply' }
  const front = workspace('frontend')
  const back = workspace('backend')
  const other = workspace('other')
  const group = { groupId: brandString<WorkspaceGroupId>('application'), collaboration: true, workspaces: [front, back] }
  const caller = await loop.create(brandString<SessionId>('caller'), options, { cwd: front.path })
  front.sessionIds.push(caller.id)
  caller.session.append('turn/start', { turn: 1 })
  const archivedSessionIds: SessionId[] = []
  const owner = (id: SessionId) => group.workspaces.find(item => item.sessionIds.includes(id))
  ctx.provide('workspaceGroups', {
    list: () => [],
    offersDelegation: id => group.collaboration && !!owner(id),
    async forSession(id) {
      const source = owner(id)
      return source && { ...group, source }
    },
    async forWorkspace(id) {
      const source = group.workspaces.find(item => item.id === id)
      return source && { ...group, source }
    },
  })
  ctx.provide('workspaceRegistry', {
    archivedSessionIds,
    environments: { mainDirectory: (id: EnvironmentId) => [front, back, other].find(item => item.defaultEnvironmentId === id)!.path },
    get: (id: WorkspaceId) => [front, back, other].find(item => item.id === id),
  } as never)
  const create = vi.fn(async ({ workspaceId, sessionId, agentPreset }: {
    workspaceId: WorkspaceId
    sessionId: SessionId
    agentPreset?: string
  }) => {
    expect(workspaceId).toBe(back.id)
    const recipient = await loop.create(sessionId, options, { cwd: back.path })
    back.sessionIds.push(recipient.id)
    return { sessionId: recipient.id, agentPreset }
  })
  const resolveAgent = vi.fn(async (id: SessionId) => ({ agent: ctx.agents.get(id)! }))
  ctx.provide('sessionController', { create, resolveAgent } as never)
  const fiber = ctx.use(plugin, { mode: 'workspace-delegation' })
  await fiber
  const approve = (answer: ApprovalOutcome = 'allowed-once') => ctx.on('approval/request', async () => answer)
  const input = (fields = args, signal = new AbortController().signal) => ({ name: 'workspace_delegate', callId: ToolCallId('dispatch'), arguments: fields, agent: caller, signal })
  const call = (fields = args, signal?: AbortSignal) => executeToolFixture(ctx, input(fields, signal))
  const summary = (agent: Agent) => ctx.sessionProjections.getProjections(agent.session, ['workspaceDelegations']).values.workspaceDelegations
  const recipient = () => ctx.agents.get(create.mock.calls[0]![0].sessionId)!
  const settled = Promise.withResolvers<undefined>()
  ctx.on('agent/inbox/inserted', ({ agent }) => {
    if (agent === caller && summary(caller)?.some(link => link.status !== 'accepted')) settled.resolve(undefined)
  })
  const message = (agent: Agent, id: string, text = 'Review status?', name = 'workspace_message') => executeToolFixture(ctx, {
    name, agent, callId: ToolCallId('message'), signal: new AbortController().signal,
    arguments: { session_id: id, request_id: 'question', message: text },
  })
  return {
    ctx, caller, front, back, other, group, archivedSessionIds, create, resolveAgent, approve, call, input, summary,
    recipient, fiber, settled: settled.promise, message, storage,
  }
}

async function restartProjection() {
  const restarted = new Context()
  onTestFinished(() => restarted.fiber.dispose())
  await restarted.use(MemorySessionDataService)
  await restarted.use(SessionProjectionRegistry)
  await restarted.sessionProjections.register(delegationProjection)
  return restarted
}

describe('workspace_delegate', () => {
  it('binds one approval to a new main session and returns the existing receipt for retries', async () => {
    const { ctx, caller, create, call, summary, recipient, approve, fiber, settled } = await setup()
    approve()
    expect(ctx.tools.get('session_send_message', caller)).toBeUndefined()
    const tool = ctx.tools.get('workspace_delegate', caller)!
    expect(tool.presentCall?.(args)).toMatchObject({ card: 'generic', rawInput: 'backend', title: 'Delegate workspace task' })
    const result = await call()
    expect(result).toMatchObject({ isError: false, value: { session_id: recipient().id, status: 'accepted' } })
    expect(tool.presentResult?.(args, result)).toEqual({ card: 'generic', title: `Delegation accepted: ${recipient().id}` })
    expect(JSON.stringify(result)).not.toContain('/projects/')
    await recipient().whenIdle()
    expect(create).toHaveBeenCalledWith({ workspaceId: 'backend', sessionId: recipient().id })
    expect(recipient().session.header).toMatchObject({ cwd: '/projects/backend' })
    expect(recipient().session.header.parentSession).toBeUndefined()
    const messages = recipient().session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'agent-message')
    expect(messages).toHaveLength(1)
    expect(messages[0]?.data).toMatchObject({ source: { kind: 'agent-message', senderSessionId: caller.id } })
    expect(JSON.stringify(messages)).not.toContain('/projects/')
    expect(JSON.stringify(messages)).not.toContain(args.request_id)
    await settled
    await caller.whenIdle()
    expect(summary(caller)).toEqual(summary(recipient()))
    const publicSummary = [{
      groupId: 'application', sourceWorkspaceId: 'frontend', targetWorkspaceId: 'backend',
      sourceSessionId: 'caller', targetSessionId: recipient().id, title: args.title, status: 'completed',
    }]
    expect(summary(caller)).toEqual(publicSummary)
    const keys = ctx.sessionProjections.summaryKeys()
    expect(ctx.sessionProjections.getProjections(caller.session, keys).values.workspaceDelegations).toEqual(publicSummary)
    const checkpoint = checkpointRowsOf(ctx, caller.session).workspaceDelegations!
    expect(delegationProjection.wire.view(delegationProjection.stateSchema.parse(checkpoint.val))).toEqual(publicSummary)
    const retry = await call()
    expect(retry).toMatchObject({ isError: false, value: { session_id: recipient().id, status: 'completed' } })
    expect(JSON.stringify(retry)).not.toContain('/projects/')
    expect(create).toHaveBeenCalledTimes(1)
    const approvals = caller.session.snapshotEvents().filter(event => event.type === 'approval/asked')
    expect(approvals).toHaveLength(1)
    expect(approvals[0]?.data.toolName).toBe('workspace_delegate')
    expect(approvals[0]?.data.reason).toContain('backend')
    expect(JSON.stringify(approvals)).not.toContain('/projects/')
    expect(approvals[0]?.data.reason).toContain(args.task)
    await fiber.dispose()
    expect(ctx.tools.get('workspace_delegate', caller)).toBeUndefined()
  })

  it.each(['rejected', 'cancelled', 'unavailable'] as const)('does not create after %s approval', async (outcome) => {
    const { approve, call, create } = await setup()
    approve(outcome)
    expect(await call()).toMatchObject({ isError: true, error: { info: { code: 'WORKSPACE_DELEGATION_NOT_APPROVED' } } })
    expect(create).not.toHaveBeenCalled()
  })

  it('rechecks the group in a captured executor, including after revocation', async () => {
    const { ctx, caller, group, approve, call, input, create } = await setup()
    approve()
    const definition = ctx.tools.get('workspace_delegate', caller)!
    for (const workspace_id of ['frontend', 'other']) {
      expect(await call({ ...args, workspace_id })).toMatchObject({ isError: true })
    }
    group.collaboration = false
    expect(ctx.tools.get('workspace_delegate', caller)).toBeUndefined()
    expect(await executeDefinitionFixture(ctx, definition, input())).toMatchObject({ isError: true })
    expect(create).not.toHaveBeenCalled()
  })

  it('refuses a changed directory after approval', async () => {
    const { ctx, back, create, call } = await setup()
    ctx.on('approval/request', async () => { back.path = '/elsewhere'; return 'allowed-once' })
    expect(await call()).toMatchObject({ isError: true })
    expect(create).not.toHaveBeenCalled()
  })

  it('does not deliver when creation fails to attach the session', async () => {
    const { create, resolveAgent, approve, call } = await setup()
    approve()
    create.mockRejectedValueOnce(new Error('attachment failed at /projects/backend'))
    const failure = await call()
    expect(failure).toMatchObject({ isError: true, error: { info: { code: 'WORKSPACE_DELEGATION_UNAVAILABLE' } } })
    expect(JSON.stringify(failure)).not.toContain('/projects/')
    expect(resolveAgent).not.toHaveBeenCalled()
  })

  it('checks the concrete target membership after restoration', async () => {
    const { resolveAgent, approve, call, recipient, back } = await setup()
    approve()
    resolveAgent.mockImplementationOnce(async () => { back.sessionIds.length = 0; return { agent: recipient() } })
    expect(await call()).toMatchObject({ isError: true })
    expect(recipient().inbox.nextTurn).toEqual([])
    expect(recipient().session.snapshotEvents().some(event => event.type === 'turn/start')).toBe(false)
  })

  it.each(['absent', 'failed', 'revoked'] as const)('stops creation when storage is %s or authority changes during flush', async (mode) => {
    const { ctx, approve, call, storage, create, group } = await setup()
    approve()
    storage()
    if (mode !== 'absent') ctx.on('session/flush', () => {
      if (mode === 'failed') throw new Error('storage failed in /projects/backend')
      group.collaboration = false
    })
    const result = await call()
    expect(result.isError).toBe(true)
    if (mode === 'absent') expect(result.error?.info?.code).toBe('WORKSPACE_DELEGATION_STORAGE_REQUIRED')
    expect(JSON.stringify(result)).not.toContain('/projects/')
    expect(create).not.toHaveBeenCalled()
  })

  it('restores the reservation across plugin reload and recovers an interrupted receipt without another dispatch', async () => {
    const { ctx, caller, approve, call, create, recipient, summary, fiber, message, group } = await setup()
    await ctx.use(plugin)
    approve()
    const durable = Promise.withResolvers<Awaited<ReturnType<typeof caller.session.readEvents>>>()
    ctx.on('session/flush', (session) => {
      if (session === caller.session && !create.mock.calls.length) durable.resolve(session.readEvents())
    })
    vi.spyOn(caller.inbox, 'replace').mockImplementationOnce(() => { throw new Error('receipt failed at /projects/backend') })
    const result = await call()
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).not.toContain('/projects/')
    await recipient().whenIdle()
    await fiber.dispose()
    expect(summary(caller)).toEqual([])
    expect(summary(recipient())?.[0]?.status).toBe('completed')
    expect(await message(caller, recipient().id, 'bypass', 'session_send_message')).toMatchObject({
      isError: true, error: { info: { code: 'SESSION_MESSAGE_DELEGATION_REQUIRED' } },
    })
    const { header, inheritedEventCount } = caller.session
    const log = { header, inheritedEventCount, events: await durable.promise, eventState: 'detached' as const }
    const restored = restoreCheckpoint(await restartProjection(), {}, log)
    expect(restored.snapshot.values.workspaceDelegations).toEqual([])
    const binding = delegationProjection.stateSchema.parse(restored.checkpoint.workspaceDelegations!.val)
    expect(binding.receipts).toMatchObject([{ sourceSessionId: caller.id, targetSessionId: recipient().id }])
    await ctx.use(plugin, { mode: 'workspace-delegation' })
    group.collaboration = false
    expect((await call()).isError).toBe(true)
    group.collaboration = true
    expect(await call()).toMatchObject({ isError: false, value: { session_id: recipient().id, status: 'completed' } })
    expect(summary(caller)).toEqual(summary(recipient()))
    expect(create).toHaveBeenCalledTimes(1)
    expect((await caller.session.readEvents()).filter(event => event.type === 'approval/asked')).toHaveLength(1)
    expect((await recipient().session.readEvents()).filter(event => event.type === 'user/message' && event.data.source.kind === 'agent-message')).toHaveLength(1)
    expect(JSON.stringify(await caller.session.readEvents())).not.toContain('Finished review')
  })

  it('does not approve or create again when target activation failed after creation', async () => {
    const { ctx, approve, call, create, resolveAgent, caller, recipient, summary } = await setup()
    approve()
    resolveAgent.mockRejectedValueOnce(new Error('temporary activation failure'))
    expect((await call()).isError).toBe(true)
    expect(summary(caller)).toEqual([])
    expect(await call({ ...args, task: 'Different task' })).toMatchObject({ isError: true, error: { info: { code: 'INVALID_ARGS' } } })
    expect(await call()).toMatchObject({ isError: true, error: { info: { code: 'WORKSPACE_DELEGATION_UNCONFIRMED' } } })
    expect(create).toHaveBeenCalledTimes(1)
    expect((await caller.session.readEvents()).filter(event => event.type === 'approval/asked')).toHaveLength(1)
    expect(ctx.agents.turnBoundaryOf(recipient().session).lastTurn).toBe(0)
  })

  it('recovers just the terminal status when the automatic report could not reach the caller', async () => {
    const { approve, call, create, resolveAgent, caller, recipient, summary, group } = await setup()
    approve()
    const attempted = Promise.withResolvers<undefined>()
    resolveAgent.mockImplementation(async (id) => {
      if (id === caller.id) {
        attempted.resolve(undefined)
        throw new Error('caller unavailable')
      }
      return { agent: recipient() }
    })
    expect((await call()).isError).toBe(false)
    await attempted.promise
    await recipient().whenIdle()
    expect(summary(caller)?.[0]?.status).toBe('accepted')
    group.collaboration = false
    expect((await call()).isError).toBe(true)
    group.collaboration = true
    expect(await call()).toMatchObject({ isError: false, value: { status: 'completed' } })
    expect(summary(caller)).toEqual(summary(recipient()))
    const end = caller.session.seq
    expect(await call()).toMatchObject({ isError: false, value: { status: 'completed' } })
    expect(caller.session.seq).toBe(end)
    expect(JSON.stringify(await caller.session.readEvents())).not.toContain('Finished review')
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('reports the final reply once, accepts follow-ups both ways and deduplicates retried messages', async () => {
    const { caller, call, recipient, approve, message, settled } = await setup()
    approve()
    await call()
    await settled
    await caller.whenIdle()
    const first = await message(caller, recipient().id)
    expect(first.isError).toBe(false)
    await recipient().whenIdle()
    expect(await message(caller, recipient().id)).toMatchObject({ isError: false, value: first.value })
    expect(await message(caller, recipient().id, 'Different text')).toMatchObject({ isError: true })
    expect(await message(recipient(), caller.id, 'Reviewed')).toMatchObject({ isError: false })
    await caller.whenIdle()
    const relays = (agent: Agent) => agent.session.snapshotEvents().flatMap(event => event.type === 'user/message'
      && event.data.source.kind === 'agent-message' ? [event.data.content] : [])
    expect(relays(caller)).toEqual([
      [{ type: 'text', text: `Session ${recipient().id} accepted API review.` }],
      [{ type: 'text', text: `Session ${recipient().id} completed API review.\nFinished review` }],
      [{ type: 'text', text: `Session ${recipient().id} sent a delegation message: ` }, { type: 'text', text: 'Reviewed' }],
    ])
    expect(relays(recipient())).toHaveLength(2)
  })

  it('deduplicates simultaneous message retries after a failed storage acknowledgement', async () => {
    const { ctx, call, caller, recipient, approve, message, settled } = await setup()
    approve()
    await call()
    await settled
    await caller.whenIdle()
    const stop = ctx.on('session/flush', (session) => {
      if (session === recipient().session) throw new Error('flush unavailable')
    })
    expect((await message(caller, recipient().id)).isError).toBe(true)
    stop()
    await recipient().whenIdle()
    const [a, b] = await Promise.all([message(caller, recipient().id), message(caller, recipient().id)])
    expect(a.isError).toBe(false)
    expect(b).toMatchObject({ isError: false, value: a.value })
    expect((await message(caller, recipient().id, 'New text')).isError).toBe(true)
    expect((await recipient().session.readEvents()).filter(event => event.type === 'user/message' && event.data.source.kind === 'agent-message')).toHaveLength(2)
  })

  it('blocks unrelated peers, the old tool, and a move during activation', async () => {
    const { ctx, group, caller, call, approve, message, recipient, settled, resolveAgent } = await setup()
    await ctx.use(plugin)
    approve()
    await call()
    await settled
    await caller.whenIdle()
    resolveAgent.mockClear()
    expect(await message(caller, 'unrelated')).toMatchObject({ isError: true })
    expect(resolveAgent).not.toHaveBeenCalled()
    expect(await message(recipient(), caller.id, 'bypass', 'session_send_message')).toMatchObject({
      isError: true, error: { info: { code: 'SESSION_MESSAGE_DELEGATION_REQUIRED' } },
    })
    resolveAgent.mockImplementationOnce(async () => {
      group.groupId = brandString<WorkspaceGroupId>('moved')
      return { agent: recipient() }
    })
    expect(await message(caller, recipient().id)).toMatchObject({ isError: true })
  })

  it('binds the approved preset, shows the directory only to the approver and never dispatches concurrent retries', async () => {
    const { ctx, call, create, settled, recipient } = await setup()
    ctx.provide('agentPresets', { resolve: async (id: string) => ({ id }) } as never)
    const question = Promise.withResolvers<string | undefined>()
    const answer = Promise.withResolvers<ApprovalOutcome>()
    ctx.on('approval/request', async (req) => {
      question.resolve(req.displayReason?.en)
      return answer.promise
    })
    const task = { ...args, agent_preset: 'reviewer' }
    const first = call(task)
    const reason = await question.promise
    expect(reason).toContain('/projects/backend')
    expect(reason).toContain('reviewer')
    expect(reason).toContain(args.task)
    expect(await call(task)).toMatchObject({ isError: true, error: { info: { code: 'WORKSPACE_DELEGATION_PENDING' } } })
    expect(create).not.toHaveBeenCalled()
    answer.resolve('allowed-once')
    expect(await first).toMatchObject({ isError: false })
    await settled
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({ workspaceId: 'backend', sessionId: recipient().id, agentPreset: 'reviewer' })
  })

  it('withdraws the pending approval on cancellation and ignores late permission', async () => {
    const { ctx, call, create } = await setup()
    const controller = new AbortController()
    const answer = Promise.withResolvers<ApprovalOutcome>()
    ctx.on('approval/request', async () => {
      controller.abort()
      return answer.promise
    })
    const result = await call(args, controller.signal)
    answer.resolve('allowed-once')
    expect(result.isError).toBe(true)
    expect(create).not.toHaveBeenCalled()
  })

  it('reports cancellation as failed without returning partial assistant text', async () => {
    const { ctx, call, caller, summary, recipient, approve, settled } = await setup()
    approve()
    ctx.on('agent/pre-step', ({ agent }, next) => {
      if (agent === recipient()) agent.cancel({ kind: 'user' })
      return next()
    })
    await call()
    await settled
    await caller.whenIdle()
    expect(summary(caller)?.[0]?.status).toBe('failed')
    expect(summary(recipient())).toEqual(summary(caller))
    const delivered = (await caller.session.readEvents()).filter(event => event.type === 'user/message')
    expect(JSON.stringify(delivered)).toContain(`Session ${recipient().id} failed API review.`)
    expect(JSON.stringify(delivered)).not.toContain('Finished review')
  })

  it('withholds a result after collaboration is revoked during the task', async () => {
    const { ctx, group, call, caller, summary, recipient, approve, fiber, resolveAgent } = await setup()
    approve()
    ctx.on('session/event', (session, event) => {
      if (event.type === 'assistant/message' && session === recipient().session) group.collaboration = false
    })
    await call()
    await recipient().whenIdle()
    expect(summary(recipient())?.[0]?.status).toBe('completed')
    expect(summary(caller)?.[0]?.status).toBe('accepted')
    await fiber.dispose()
    expect(resolveAgent).not.toHaveBeenCalledWith(caller.id)
    expect(JSON.stringify(await caller.session.readEvents())).not.toContain('Finished review')
  })

  it('fails closed before activating a direct recipient if the caller projection cannot be read', async () => {
    const { ctx, caller, resolveAgent, message } = await setup()
    await ctx.use(plugin)
    caller.inject(createUserMessage({
      source: { kind: 'tool', callId: ToolCallId('broken'), workspaceDispatch: { key: 'invalid' } },
      content: [{ type: 'text', text: 'Delivery unconfirmed.' }],
    }))
    const result = await message(caller, 'other', 'Hello', 'session_send_message')
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'SESSION_MESSAGE_DELEGATION_REQUIRED' } } })
    expect(resolveAgent).not.toHaveBeenCalled()
  })

  it('blocks a captured direct tool after its delegation projection has been released', async () => {
    const { ctx, caller, resolveAgent } = await setup()
    const fiber = ctx.use(plugin)
    await fiber
    const tool = ctx.tools.get('session_send_message', caller)!
    await fiber.dispose()
    const result = await executeDefinitionFixture(ctx, tool, {
      name: 'session_send_message', agent: caller, callId: ToolCallId('stale'), signal: new AbortController().signal,
      arguments: { session_id: 'other', message: 'Hello' },
    })
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'SESSION_MESSAGE_DELEGATION_REQUIRED' } } })
    expect(resolveAgent).not.toHaveBeenCalled()
  })

  it('keeps the separate ordinary messaging tool usable between unrelated sessions', async () => {
    const { ctx, caller, group, message, resolveAgent } = await setup()
    await ctx.use(plugin)
    group.collaboration = false
    const unrelated = await createTestAgent(
      ctx, brandString<SessionId>('unrelated'), { provider: 'fixture', model: 'reply' }, { cwd: '/projects/other' },
    )
    resolveAgent.mockResolvedValueOnce({ agent: unrelated })
    expect(await message(caller, unrelated.id, 'Hello', 'session_send_message')).toMatchObject({ isError: false })
    await unrelated.whenIdle()
  })

  it('withholds reply text for a mixed user turn and blocks old-tool delivery even after delegation unload', async () => {
    const { ctx, caller, recipient, fiber, approve, call, settled, message, resolveAgent } = await setup()
    await ctx.use(plugin)
    approve()
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      const decision = await next()
      if (agent === recipient() && decision.kind === 'enter') {
        decision.messages.push(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Private note' }] }))
      }
      return decision
    })
    await call()
    await settled
    await caller.whenIdle()
    const events = JSON.stringify(await caller.session.readEvents())
    expect(events).not.toContain('Private note')
    expect(events).not.toContain('API review.\\nFinished review')
    await fiber.dispose()
    resolveAgent.mockClear()
    expect(await message(caller, recipient().id, 'bypass', 'session_send_message')).toMatchObject({
      isError: true, error: { info: { code: 'SESSION_MESSAGE_DELEGATION_REQUIRED' } },
    })
    expect(resolveAgent).not.toHaveBeenCalled()
  })

  it('restores a checkpoint and its suffix like a full replay without sending a second report', async () => {
    const { ctx, caller, call, summary, approve, recipient, settled } = await setup()
    approve()
    await call()
    const rows = checkpointRowsOf(ctx, caller.session)
    await settled
    await caller.whenIdle()
    const restarted = await restartProjection()
    const { header, inheritedEventCount } = caller.session
    const log = { header, inheritedEventCount, events: await caller.session.readEvents(), eventState: 'detached' as const }
    for (const checkpoint of [rows, {}, { workspaceDelegations: { ...rows.workspaceDelegations!, ver: 999 } }]) {
      const result = restoreCheckpoint(restarted, checkpoint, log)
      expect(result.snapshot.values.workspaceDelegations).toEqual(summary(recipient()))
    }
    expect(caller.session.seq).toBe(log.events.length)
  })
})
