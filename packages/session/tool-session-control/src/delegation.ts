/** 同组工作区的受限委派。工具可见性只控制发现，执行时另行授权。@module */
import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { createUserMessage, type MessageId } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { delegationProjection, type DelegationState } from './projection.ts'
import type { WorkspaceDelegation } from './types.ts'

type Links = ProjectionHandle<DelegationState>

async function persist(ctx: Context, session: Session): Promise<void> {
  if (!await ctx.sessions.flush(session).catch(unavailable)) {
    throw new HarnessError('Workspace delegation requires session storage. Enable persistence before delegating.', 'WORKSPACE_DELEGATION_STORAGE_REQUIRED')
  }
}

function digest(...values: readonly (string | undefined)[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

function unavailable(cause: unknown): never {
  if (cause instanceof Error && cause.name === 'AbortError') throw cause
  throw new HarnessError(
    'Workspace delegation unavailable. Check the workspace, preset and session access before retrying with the same request_id.',
    'WORKSPACE_DELEGATION_UNAVAILABLE', { cause },
  )
}

function denied(): never {
  throw new HarnessError(
    'Workspace delegation requires two different, available workspaces in the same collaboration-enabled group. Check membership and session access.',
    'WORKSPACE_DELEGATION_DENIED',
  )
}

async function route(ctx: Context, callerId: SessionId, targetId: WorkspaceId) {
  const groups = ctx.get('workspaceGroups')
  const group = await groups?.forSession(callerId).catch(unavailable)
  if (!group?.collaboration || group.source.kind !== 'workspace') denied()
  const source = group.source
  const target = group.workspaces.find(item => item.id === targetId)
  if (!target || source.id === target.id || source.path === target.path) denied()
  return {
    groupId: group.groupId, sourceWorkspaceId: source.id, targetWorkspaceId: target.id,
    location: digest(source.path, target.path),
    sourcePath: source.path, targetPath: target.path,
  }
}

type Route = Awaited<ReturnType<typeof route>>

type Binding = Pick<Route, 'groupId' | 'sourceWorkspaceId' | 'targetWorkspaceId' | 'location'>
type Receipt = DelegationState['receipts'][number]

function matches(a: Binding, b: Binding): boolean {
  return a.groupId === b.groupId && a.sourceWorkspaceId === b.sourceWorkspaceId && a.targetWorkspaceId === b.targetWorkspaceId
    && a.location === b.location
}

/** 工作区当前的主目录；工作区不存在时返回 `undefined`。 */
function directoryOf(ctx: Context, workspaceId: WorkspaceId): string | undefined {
  const workspace = ctx.workspaceRegistry.get(workspaceId)
  return workspace && ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
}

function assertMember(ctx: Context, agent: Agent, workspaceId: WorkspaceId, path: string): void {
  const workspace = ctx.workspaceRegistry.get(workspaceId)
  if (ctx.fiber.uid === null || ctx.agents.get(agent.id) !== agent || agent.session.header.origin === 'subagent'
    || !workspace || directoryOf(ctx, workspaceId) !== path || !workspace.sessionIds.includes(agent.id)
    || ctx.workspaceRegistry.archivedSessionIds.includes(agent.id)
    || !ctx.get('workspaceGroups')?.offersDelegation(agent.id)) denied()
}

async function checkPair(ctx: Context, source: SessionId, target: SessionId, expected: Binding): Promise<Route> {
  const [forward, reverse] = await Promise.all([
    route(ctx, source, expected.targetWorkspaceId), route(ctx, target, expected.sourceWorkspaceId),
  ])
  if (!matches(forward, expected) || reverse.groupId !== expected.groupId
    || reverse.sourceWorkspaceId !== expected.targetWorkspaceId || reverse.sourcePath !== forward.targetPath
    || reverse.targetPath !== forward.sourcePath || target === source) denied()
  return forward
}

function assertPair(ctx: Context, source: Agent, target: Agent, expected: Route): void {
  assertMember(ctx, source, expected.sourceWorkspaceId, expected.sourcePath)
  assertMember(ctx, target, expected.targetWorkspaceId, expected.targetPath)
}

function relay(senderSessionId: SessionId, link: WorkspaceDelegation, text: string) {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'agent-message', form: 'relay', senderSessionId, workspaceDelegation: link },
  })
}

function confirm(caller: Agent, link: WorkspaceDelegation, notice?: MessageId): void {
  const message = relay(link.targetSessionId, link, `Session ${link.targetSessionId} ${link.status} ${link.title}.`)
  writeInbox(() => {
    if (!notice || !caller.inbox.replace(notice, message)) caller.inject(message)
  })
}

function delegateTool(ctx: Context, links: Links): ToolDefinition {
  const pending = new Set<string>()
  return defineTool({
    name: 'workspace_delegate',
    host: 'independent',
    description: 'Ask for approval to start an independent session in another workspace in this group. Returns acceptance, not completion. The final reply arrives separately.',
    parameters: {
      workspace_id: { type: 'string', required: true, description: 'Target workspace ID from the current group.' },
      request_id: { type: 'string', required: true, description: 'Unique task key in this session. Reuse it for retries.' },
      title: { type: 'string', required: true, description: 'Short task title visible to group members.' },
      task: { type: 'string', required: true, description: 'Complete instructions for the new session.' },
      agent_preset: { type: 'string', description: 'Agent preset ID. Omit for the current default.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        session_id: { type: 'string', required: true },
        status: { type: 'string', required: true, enum: ['accepted', 'completed', 'failed'] },
      } },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
      presentationMeta: (_args, result) => result,
    },
    presentCall: args => ({
      card: 'generic', kind: 'other', title: 'Delegate workspace task', rawInput: args.workspace_id,
      content: [{ type: 'text', text: [args.title, args.agent_preset, args.task].filter(Boolean).join('\n') }],
    }),
    presentResult: (_args, result) => {
      const meta = result.meta
      if (result.isError || !meta || typeof meta !== 'object' || Array.isArray(meta) || typeof meta.session_id !== 'string'
        || typeof meta.status !== 'string' || !['accepted', 'completed', 'failed'].includes(meta.status)) return undefined
      return { card: 'generic', title: `Delegation ${meta.status}: ${meta.session_id}` }
    },
    async execute(args, exec) {
      const caller = exec.agent
      if (!caller) throw new ToolContextUnavailableError('workspace_delegate requires a calling agent')
      if (!args.title.trim() || !args.task.trim() || !args.workspace_id.trim() || !args.request_id.trim()
        || args.agent_preset?.trim() === '') throw new ToolArgsError(['Delegation fields cannot be blank.'])
      const targetId = brandString<WorkspaceId>(args.workspace_id)
      const key = digest(caller.id, args.request_id)
      if (pending.has(key)) throw new HarnessError('This delegation is pending. Wait for its receipt.', 'WORKSPACE_DELEGATION_PENDING')
      pending.add(key)
      try {
        const approved = await route(ctx, caller.id, targetId)
        assertMember(ctx, caller, approved.sourceWorkspaceId, approved.sourcePath)
        const fingerprint = digest(targetId, args.title, args.task, args.agent_preset)
        const state = links.stateOf(caller.session)
        const receipt = state.receipts.find(item => item.sourceSessionId === caller.id && item.key === key)
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) throw new ToolArgsError(['This request_id already identifies a different task.'])
          if (!matches(approved, receipt)) denied()
          const { link } = await verifiedPeer(ctx, links, caller, receipt, exec.signal)
          exec.signal.throwIfAborted()
          const local = links.stateOf(caller.session).records.find(item => item.targetSessionId === receipt.targetSessionId)
          if (local?.status !== link.status) {
            if (local && local.status !== 'accepted') denied()
            // 只同步已核实的状态，不能补发可能在撤权期间产生的回复。
            confirm(caller, link, receipt.notice)
          }
          return { session_id: link.targetSessionId, status: link.status }
        }
        const presets = ctx.get('agentPresets')
        const preset = (await presets?.resolve(args.agent_preset).catch(unavailable))?.id
        if (args.agent_preset !== undefined && preset !== args.agent_preset) throw new ToolArgsError(['The requested agent preset is unavailable.'])
        exec.signal.throwIfAborted()
        const target = `${targetId} (${approved.targetPath})`
        const reason = `Delegate to workspace ${targetId}\nAgent preset: ${preset ?? 'none'}\nTitle: ${args.title}\nTask: ${args.task}`
        const decision = await ctx.get('approval')?.request({
          agent: caller, toolName: exec.name, callId: exec.rootCallId, signal: exec.signal, reason,
          displayReason: { en: `Target: ${target}\n${reason}`, zh: `委派到工作区 ${target}\n预设：${preset ?? '无'}\n标题：${args.title}\n任务：${args.task}` },
        }).catch(unavailable)
        exec.signal.throwIfAborted()
        if (decision !== 'allowed-once') {
          throw new HarnessError(`Workspace delegation approval: ${decision ?? 'unavailable'}. No session created.`, 'WORKSPACE_DELEGATION_NOT_APPROVED')
        }
        const { groupId, sourceWorkspaceId, targetWorkspaceId, location } = approved
        const sessionId = brandString<SessionId>(`session-${randomUUID()}`)
        const binding: Receipt = {
          groupId, sourceWorkspaceId, targetWorkspaceId, location, key, fingerprint,
          sourceSessionId: caller.id, targetSessionId: sessionId,
        }
        // 即使创建成功后立即退出，同一请求也只能核对这个目标。
        const notice = createUserMessage({
          source: { kind: 'tool', callId: exec.rootCallId, workspaceDispatch: binding },
          content: [{ type: 'text', text: 'Workspace delegation approved. Delivery unconfirmed. Check with the same request_id; do not dispatch again.' }],
        })
        writeInbox(() => { caller.inject(notice) })
        await persist(ctx, caller.session)
        if (!links.stateOf(caller.session).receipts.some(item => item.notice === notice.id)) denied()
        if (!matches(approved, await route(ctx, caller.id, targetId))
          || directoryOf(ctx, targetId) !== approved.targetPath) denied()
        assertMember(ctx, caller, approved.sourceWorkspaceId, approved.sourcePath)
        exec.signal.throwIfAborted()
        const created = await ctx.sessionController.create({
          workspaceId: targetId, sessionId, ...preset === undefined ? {} : { agentPreset: preset },
        }).catch(unavailable)
        exec.signal.throwIfAborted()
        if (created.sessionId !== sessionId || created.agentPreset !== preset) denied()
        const found = await ctx.sessionController.resolveAgent(created.sessionId).catch(unavailable)
        if ('error' in found) unavailable(found.error)
        const recipient = found.agent
        if (recipient.id !== created.sessionId || recipient.session.header.cwd !== approved.targetPath) denied()
        await checkPair(ctx, caller.id, recipient.id, approved)
        exec.signal.throwIfAborted()
        assertPair(ctx, caller, recipient, approved)
        if (recipient.status !== 'idle' || ctx.agents.turnBoundaryOf(recipient.session).lastTurn !== 0
          || recipient.inbox.nextTurn.length || recipient.inbox.nextStep.length) denied()
        const link = { ...binding, title: args.title, status: 'accepted' as const }
        writeInbox(() => { recipient.followup(relay(caller.id, link, `Session ${caller.id} delegated ${link.title}:\n${args.task}`)) })
        confirm(caller, link, notice.id)
        await persist(ctx, recipient.session)
        return { session_id: recipient.id, status: link.status }
      } finally {
        pending.delete(key)
      }
    },
  })
}

async function peer(ctx: Context, links: Links, caller: Agent, id: SessionId, signal: AbortSignal) {
  const state = links.stateOf(caller.session)
  const receipt = state.receipts.find(item =>
    (item.sourceSessionId === caller.id && item.targetSessionId === id)
    || (item.targetSessionId === caller.id && item.sourceSessionId === id))
  if (!receipt || caller.id === id || !state.records.some(item => item.targetSessionId === receipt.targetSessionId)) denied()
  return (await verifiedPeer(ctx, links, caller, receipt, signal)).agent
}

async function verifiedPeer(ctx: Context, links: Links, caller: Agent, receipt: Receipt, signal: AbortSignal) {
  const { sourceSessionId, targetSessionId } = receipt
  const sender = caller.id === sourceSessionId
  const id = sender ? targetSessionId : sourceSessionId
  await checkPair(ctx, sourceSessionId, targetSessionId, receipt)
  signal.throwIfAborted()
  const found = await ctx.sessionController.resolveAgent(id).catch(unavailable)
  if ('error' in found) unavailable(found.error)
  if (found.agent.id !== id) denied()
  const other = links.stateOf(found.agent.session)
  const counterpart = other.receipts.find(item => item.targetSessionId === targetSessionId)
  if (!counterpart) unconfirmed()
  if (counterpart.sourceSessionId !== sourceSessionId || counterpart.key !== receipt.key
    || counterpart.fingerprint !== receipt.fingerprint || !matches(counterpart, receipt)) denied()
  const current = await checkPair(ctx, sourceSessionId, targetSessionId, receipt)
  signal.throwIfAborted()
  assertPair(ctx, sender ? caller : found.agent, sender ? found.agent : caller, current)
  const link = links.stateOf(found.agent.session).records.find(item =>
    item.targetSessionId === targetSessionId && item.sourceSessionId === sourceSessionId)
  if (!link) unconfirmed()
  return { agent: found.agent, link }
}

function unconfirmed(): never {
  throw new HarnessError(
    'Workspace delegation delivery is unconfirmed. Check the target before issuing any new request. Retrying this request_id will only check status.',
    'WORKSPACE_DELEGATION_UNCONFIRMED',
  )
}

function writeInbox(write: () => void): void {
  try {
    write()
  } catch (cause) {
    unavailable(cause)
  }
}

function messageTool(ctx: Context, links: Links): ToolDefinition {
  return defineTool({
    name: 'workspace_message',
    host: 'independent',
    description: 'Ask a follow-up or report progress to the other session of a workspace delegation. The receipt confirms delivery, not a reply. Do not echo acknowledgements.',
    parameters: {
      session_id: { type: 'string', required: true, description: 'The other session ID shown on the task.' },
      request_id: { type: 'string', required: true, description: 'Unique message key for this recipient. Reuse it for retries.' },
      message: { type: 'string', required: true, description: 'Text to send.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { message_id: { type: 'string', required: true } } },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
    },
    presentCall: args => ({
      card: 'generic', kind: 'other', title: 'Message delegation partner', rawInput: args.session_id,
      content: [{ type: 'text', text: args.message }],
    }),
    async execute(args, exec) {
      const caller = exec.agent
      if (!caller) throw new ToolContextUnavailableError('workspace_message requires a calling agent')
      if (!args.request_id.trim() || !args.message.trim()) throw new ToolArgsError(['Message and request_id cannot be blank.'])
      const key = digest(caller.id, args.request_id)
      const recipient = await peer(ctx, links, caller, brandString<SessionId>(args.session_id), exec.signal)
      exec.signal.throwIfAborted()
      const fingerprint = digest(args.message)
      const prior = links.stateOf(recipient.session).messages.find(item => item.sender === caller.id && item.key === key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new ToolArgsError(['This request_id already identifies another message.'])
        await persist(ctx, recipient.session)
        return { message_id: prior.id }
      }
      const message = createUserMessage({
        source: { kind: 'agent-message', form: 'relay', senderSessionId: caller.id, workspaceMessage: { key, fingerprint } },
        content: [{ type: 'text', text: `Session ${caller.id} sent a delegation message: ` }, { type: 'text', text: args.message }],
      })
      writeInbox(() => { recipient.steer(message) })
      await persist(ctx, recipient.session)
      return { message_id: message.id }
    },
  })
}

async function report(ctx: Context, links: Links, agent: Agent, link: WorkspaceDelegation, answer: number | null, signal: AbortSignal) {
  let text = `Session ${agent.id} ${link.status} ${link.title}.`
  if (link.status === 'completed' && answer !== null) {
    const [event] = await agent.session.readEvents(SessionLogOffset(answer), SessionLogOffset(answer + 1))
    if (event?.type !== 'assistant/message') denied()
    const reply = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    if (reply) text += `\n${reply}`
  }
  const recipient = await peer(ctx, links, agent, link.sourceSessionId, signal)
  signal.throwIfAborted()
  const receipt = links.stateOf(recipient.session).records.find(item => item.targetSessionId === agent.id)
  if (receipt?.status === 'accepted') recipient.steer(relay(agent.id, link, text))
}

function installReports(ctx: Context, links: Links): void {
  const lifetime = new AbortController()
  const pending = new Set<Promise<void>>()
  ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.all(pending)
  })
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    const state = links.stateOf(session)
    if (state.settled !== event.seq) return
    const link = state.records.find(item => item.targetSessionId === session.id)
    const agent = ctx.agents.get(session.id)
    if (!link || agent?.session !== session) return
    const answer = state.answer === 'withheld' ? null : state.answer
    const delivery = report(ctx, links, agent, link, answer, lifetime.signal)
      .catch((error: unknown) => {
        if (!lifetime.signal.aborted) ctx.logger.warn(`Delegation result from ${agent.id} was not sent: ${String(error)}`)
      })
      .finally(() => pending.delete(delivery))
    pending.add(delivery)
  })
}

/** 仅在具有协作资格的主会话中显示工具。
 * @param ctx - 委派实例的上下文。
 */
export async function installDelegation(ctx: Context): Promise<void> {
  const links = await ctx.sessionProjections.register(delegationProjection)
  if (ctx.fiber.uid === null) return
  installReports(ctx, links)
  const tools = [delegateTool(ctx, links), messageTool(ctx, links)]
  function available(scope?: object): boolean {
    if (!scope || !('id' in scope) || typeof scope.id !== 'string') return false
    const agent = ctx.agents.get(brandString<SessionId>(scope.id))
    return agent === scope && agent.session.header.origin !== 'subagent' && ctx.get('workspaceGroups')?.offersDelegation(agent.id) === true
  }
  ctx.tools.include({
    get: (name, scope) => available(scope) ? tools.find(tool => tool.name === name) : undefined,
    getAll: scope => available(scope) ? tools : [],
  })
}
