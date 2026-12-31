/** 运行在每一代 Web Host 中的无密钥模型和工作观察器。 */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-api-terminal-controller'
import type { TerminalInput, WebTerminalId } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-jobs'
import { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { inputChannel } from '../../../../../../../packages/api/terminal-controller/tests/input.ts'

const session = brandString<SessionId>('process-handoff')
const terminal = brandString<WebTerminalId>('handoff-terminal')
type Phase = 'A' | 'B' | 'C'
const command = [
  'echo $$ >> starts',
  'for phase in A B C; do',
  '  while [ ! -e tick-$phase ]; do sleep 0.02; done',
  '  echo output-$phase-$$',
  'done',
  'while [ ! -e finish ]; do sleep 0.02; done',
].join('\n')

function* call(id: string, name: string, args: object): Generator<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>(id), name, arguments: JSON.stringify(args) } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

function say(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

async function observeShell(ctx: Context, agent: Agent, phase: Phase, signal: AbortSignal) {
  const input = inputChannel<TerminalInput>()
  const invocation: RemoteInvocation = {
    request: { namespace: 'terminal', method: 'attach', args: {} }, service: 'terminalController', signal,
    peer: { id: brandString<PeerId>('window'), ctx: agent.ctx, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
    uplink: <T>() => input.source as AsyncIterable<unknown> as AsyncIterable<T>, uplinkWindow: undefined,
  }
  const frames = ctx.extend({ invocation }).terminalController.attach(agent, terminal, signal)
  let screen = ''
  let output = ''
  for await (const frame of frames) {
    if (frame.type === 'snapshot') {
      screen = frame.screen
      const init = phase === 'A' ? 'export MARK=kept; ' : ''
      input.push({ type: 'write', sequence: 1, data: `${init}echo shell-${phase}-$MARK-$$\n` })
    } else if (frame.type === 'output') {
      output += frame.data
      const match = new RegExp(`shell-${phase}-kept-(\\d+)\\r?\\n`, 'u').exec(output)
      if (match) return { screen, shellPid: Number(match[1]) }
    }
  }
  throw new Error(`Terminal ended before the shell replied: ${output}`)
}

/** 仅在真实 Web 插件树中观察本次测试使用的服务。 */
export const inject = ['agents', 'sessionController', 'jobs', 'llm', 'terminalController', 'connection']

/**
 * 在交接恢复前注册模型。每代就绪后，测试通过已认证的请求读取当代进程内的工作。
 * @param ctx - 当前 Host 的服务上下文。
 * @param config - 启动补丁指定的代次。
 */
export function apply(ctx: Context, config: { phase: Phase }): void {
  const { phase } = config
  const requests: GenerateOptions[] = []
  class Model extends LlmAdapter {
    override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      requests.push(options)
      if (phase === 'A' && requests.length === 1) {
        yield* call('start', 'bash', { description: 'Start a controlled command', command, run_in_background: true })
      } else if (phase !== 'C') {
        const [job] = ctx.jobs.list(session)
        assert.ok(job)
        yield* call(`wait-${phase}`, 'job_output', { job_id: job.id, wait: true, timeout_ms: 120_000 })
      } else {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
  }
  ctx.effect(() => ctx.llm.registerAdapter(['handoff'], new Model()))
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/process-handoff', methods: ['POST'], requestBody: 'buffered',
    async fetch() {
      const stop = new AbortController()
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(30_000)])
      try {
        return Response.json(await observe(ctx, phase, requests, signal))
      } catch (error) {
        return new Response(String(error), { status: 500 })
      } finally { stop.abort() }
    },
  }))
}
/** 每代进程内读出的工作记录，仅供配套测试断言。 */
export type Observation = Awaited<ReturnType<typeof observe>>

async function observe(ctx: Context, phase: Phase, requests: GenerateOptions[], signal: AbortSignal) {
  if (phase === 'A') await ctx.sessionController.create({ sessionId: session, cwd: process.cwd(), agentPreset: 'standard' })
  const agent = ctx.agents.get(session)
  assert.ok(agent, `Missing active session in ${phase}`)
  if (phase === 'A') {
    await ctx.terminalController.create(agent, { id: terminal, cols: 100, rows: 30 }, signal)
    agent.followup(say('Start the command'))
  }
  const shell = await observeShell(ctx, agent, phase, signal)
  await writeFile(`tick-${phase}`, '')
  const initial = phase === 'A' ? 2 : 1
  while (requests.length < initial) await delay(20, undefined, { signal })
  const [job] = ctx.jobs.list(session)
  assert.ok(job)
  const output = () => ctx.jobs.readAt(job.id, 0, session).chunks.map(chunk => chunk.text).join('')
  while (!output().endsWith('\n') || !output().includes(`output-${phase}-`)) await delay(20, undefined, { signal })
  if (phase === 'C') {
    await agent.whenIdle()
    await writeFile('finish', '')
    while (requests.length < 3) await delay(20, undefined, { signal })
    await agent.whenIdle()
    await ctx.terminalController.close(agent, terminal)
  } else {
    // job_output 持有等待者时暂不可移交。交接请求会结束等待并将本次增量写入 Session。
    while (ctx.jobs.canHandOver(job.id)) await delay(20, undefined, { signal })
    if (phase === 'A') agent.followup(say('Queued after both handoffs'))
  }
  const events = agent.session.snapshotEvents().filter(event => event.type === 'job/registered' || event.type === 'job/settled')
  return {
    pid: process.pid, ...shell, output: output(), job: ctx.jobs.get(job.id, session),
    events: events.map(event => [event.type, event.data.jobId]),
    requests: requests.map(request => ({
      tools: request.messages.filter(message => message.role === 'tool').map(message => ({
        id: message.toolCallId, content: JSON.stringify(message.content),
      })),
      inputs: request.messages.filter(message => message.role === 'user'
        && (message.source?.kind === 'user' || message.source?.kind === 'tool-jobs')).map(message => JSON.stringify(message.content)),
    })),
  }
}
