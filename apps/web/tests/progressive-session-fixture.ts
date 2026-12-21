// 手动 Web 性能清单使用的合成少轮高密度工具历史：经 Session 生成，使打开路径走到与持久化
// 会话相同的事件形态；唯一标记定位语义行，不依赖 CSS 模块名或虚拟列表位置。内容不来自真实会话。
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  type ToolCallId,
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { openSyntheticSession, type SyntheticHistorySession } from './synthetic-session.ts'
// 把 session/title 事件声明带入夹具构建器。
import type {} from '@deepseek-ai/dsh-session-title'

/** 单个生成轮次的工具布局：`steps` 个工具步，每步并行 `callsPerStep` 个 bash 调用。 */
interface TurnPlan {
  readonly steps: number
  readonly callsPerStep: number
}

/** 单个确定性高密度夹具的生成选项：标记命名空间、可搜索标题、轮次数与按轮次给出的工具布局。 */
interface ProgressiveSessionFixtureOptions {
  readonly markerPrefix: string
  readonly title: string
  /** 省略时为 {@link DEFAULT_TURNS}。 */
  readonly turns?: number
  /** 省略时每一轮都是 {@link STEPPED_TURN}。 */
  readonly turnPlan?: (turn: number) => TurnPlan
}

/** 随夹具返回的语义标记助手，分别定位用户消息、收尾助手消息与单次 bash 调用。 */
interface ProgressiveSessionMarkers {
  user(turn: number): string
  assistant(turn: number): string
  tool(turn: number, step: number, index: number): string
}

/** 生成的 JSONL（`{{sessionId}}` 与 `{{cwd}}` 由 seedSession 实例化），以及场景要断言的标记与基数。 */
export interface ProgressiveSessionFixture {
  readonly log: string
  readonly markers: ProgressiveSessionMarkers
  readonly title: string
  readonly turns: number
  readonly totalToolCalls: number
  readonly totalEvents: number
}

/** 高密度夹具默认的已关闭轮次数。 */
const DEFAULT_TURNS = 6

/** 贴近真实的长轮次：步数多，每步少量并行调用。 */
const STEPPED_TURN: TurnPlan = { steps: 24, callsPerStep: 4 }

const MODEL = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }
const text = (value: string): { type: 'text'; text: string }[] => [{ type: 'text', text: value }]
const pad = (value: number): string => String(value).padStart(2, '0')

// 追加一个工具步：请求头、携带 `calls` 个 bash 调用的助手消息，随后是全部 tool/call 与 tool/result。
function appendToolStep(
  session: SyntheticHistorySession,
  marker: (step: number, index: number) => string,
  turn: number,
  step: number,
  calls: number,
): void {
  const header = { turn, step }
  const dispatches = Array.from({ length: calls }, (_, index) => {
    const label = marker(step, index)
    return {
      label,
      index,
      callId: brandString<ToolCallId>(`perf-progressive-${label.toLowerCase()}`),
      args: JSON.stringify({ command: `printf '${label}\\n'`, description: `Emit ${label}` }),
    }
  })
  session.append('request/header', { header: { config: MODEL }, reason: turn === 1 && step === 1 ? 'initial' : 'change' })
  session.append('assistant/message', {
    stream: [], ...header,
    message: createAssistantMessage({
      content: [
        { type: 'reasoning', text: `Step ${String(step)} dispatches ${String(calls)} synthetic bash calls.` },
        ...dispatches.map(({ callId, args }) => ({ type: 'tool-call' as const, id: callId, name: 'bash', arguments: args })),
      ],
      source: MODEL,
    }),
    usage: { inputTokens: 6_000 + turn * 100, outputTokens: 400 + calls * 20, cacheReadTokens: 3_000, reasoningTokens: 60 },
  }, { surfaceOp: 'append' })
  for (const { label, index, callId, args } of dispatches) {
    const source = session.append('tool/call', { ...header, callId, name: 'bash', arguments: args })
    const lines = [label, ...Array.from({ length: 5 }, (_, line) => `synthetic line ${String(line)} of call ${String(index)} ${'data'.repeat(10)}`)]
    session.append('tool/result', {
      ...header,
      message: createToolResultMessage({ callId, isError: false, content: text(lines.join('\n')) }),
    }, { surfaceOp: 'append', sourceEventSeqs: [source.seq] })
  }
}

/**
 * 构建一份高密度工具调用的合成会话日志。每轮 = 用户消息 + `steps` 个工具步 + 收尾文本步；
 * 受保护的系统提示是首个 surface 事件，先于任何用户消息。
 * @param options - 标记命名空间、标题、轮次数，以及每轮的工具布局。
 * @returns JSONL，连同场景要断言的标记助手与基数。
 */
export async function createProgressiveSessionFixture(
  options: ProgressiveSessionFixtureOptions,
): Promise<ProgressiveSessionFixture> {
  const turns = options.turns ?? DEFAULT_TURNS
  const planOf = (turn: number): TurnPlan => options.turnPlan?.(turn) ?? STEPPED_TURN
  const prefix = `PROGRESSIVE_${options.markerPrefix}`
  const markers: ProgressiveSessionMarkers = {
    user: turn => `${prefix}_USER_${pad(turn)}`,
    assistant: turn => `${prefix}_ASSISTANT_${pad(turn)}`,
    tool: (turn, step, index) => `${prefix}_TOOL_${pad(turn)}_${pad(step)}_${pad(index)}`,
  }
  await using fixture = await openSyntheticSession(`perf-progressive-${options.markerPrefix.toLowerCase()}-template`)
  const { session } = fixture
  let totalToolCalls = 0
  for (let turn = 1; turn <= turns; turn += 1) {
    const plan = planOf(turn)
    totalToolCalls += plan.steps * plan.callsPerStep
    session.append('turn/start', { turn })
    for (let step = 1; step <= plan.steps + 1; step += 1) {
      session.append('step/start', { turn, step })
      if (turn === 1 && step === 1) {
        session.append('system/message', {
          turn, step, message: createSystemMessage('Synthetic performance system prompt.'),
        }, { surfaceOp: 'append' })
      }
      if (step === 1) {
        const user = session.append('user/message', createUserMessage({
          content: text(`${markers.user(turn)} Run the dense synthetic batch for turn ${String(turn)}.`),
          source: { kind: 'user' },
        }), { surfaceOp: 'append' })
        if (turn === 1) {
          session.append('session/title', { title: options.title, messageSeqs: [user.seq], source: { kind: 'fallback' } })
        }
      }
      if (step <= plan.steps) {
        appendToolStep(session, (toolStep, index) => markers.tool(turn, toolStep, index), turn, step, plan.callsPerStep)
      } else {
        // 收尾文本步：偶数轮附带一段围栏代码，覆盖 Markdown 渲染成本。
        const code = turn % 2 === 0
          ? `\n\n\`\`\`ts\n${Array.from({ length: 16 }, (_, index) => `const turn_${String(turn)}_value_${String(index)} = ${String(turn * 100 + index)}`).join('\n')}\n\`\`\``
          : ''
        session.append('request/header', { header: { config: MODEL }, reason: 'change' })
        session.append('assistant/message', {
          stream: [], turn, step,
          message: createAssistantMessage({
            content: text(`${markers.assistant(turn)} Turn ${String(turn)} finished ${String(plan.steps)} steps`
              + ` and ${String(plan.steps * plan.callsPerStep)} synthetic tool calls.${code}`),
            source: MODEL,
          }),
          usage: { inputTokens: 8_000 + turn * 100, outputTokens: 200 },
        }, { surfaceOp: 'append' })
      }
      session.append('step/end', { turn, step })
    }
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  const events = session.snapshotEvents()
  return {
    log: [
      JSON.stringify({
        type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 1_700_000_000_000,
        cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0,
      }),
      ...events.map(event => JSON.stringify(event)),
      '',
    ].join('\n'),
    markers,
    title: options.title,
    turns,
    totalToolCalls,
    totalEvents: events.length,
  }
}
