/** 在限定项目内执行只读分析，较大的结果仍交给同一个项目的索引。 */
import type { Context } from '@deepseek-ai/cordis'
import { realpath } from 'node:fs/promises'
import { HarnessError } from '@deepseek-ai/dsh-error'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type { ContextModeEngine } from './engine.ts'
import type { Config } from './index.ts'
import type { ProjectAccess } from './project-access.ts'
import { runRestricted } from './restricted-runner.ts'

const program = z.object({
  language: z.string().min(1), code: z.string(), intent: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(), background: z.literal(false).optional(),
})
const batch = z.object({
  commands: z.array(z.string().min(1)).min(1), queries: z.array(z.string().min(1)).min(1),
})

function parseCommands(name: string, input: Record<string, unknown>) {
  if (name === 'ctx_batch') {
    const parsed = batch.safeParse(input)
    if (!parsed.success) throw new ToolArgsError(['Provide nonempty commands and queries.'])
    return { language: 'shell', commands: parsed.data.commands, queries: parsed.data.queries, timeoutMs: undefined }
  }
  const parsed = program.safeParse(input)
  if (!parsed.success) throw new ToolArgsError(['Provide language and code for foreground execution, with a positive timeout.'])
  const { language, code, intent, timeoutMs } = parsed.data
  return { language, commands: [code], queries: intent?.trim() ? [intent] : [], timeoutMs }
}

/**
 * 一批命令共享时间和输出预算。任一进程不能隔离时，不调用上游的非受限执行入口。
 * @param ctx 本机进程服务的上下文。
 * @param engine 与项目绑定的索引引擎。
 * @param config 执行和输出预算。
 * @param access 已核准的目录。
 * @param input 工具输入。
 * @param exec 当前工具执行。
 * @returns 原始结果、索引指针或限定在本次输出中的检索结果。
 */
export async function executeAnalysis(
  ctx: Context, engine: ContextModeEngine, config: Pick<Config, 'executionTimeoutMs' | 'executionMaxBytes' | 'executionGraceMs'>
    & { readonly replaceTriggerBytes: number }, access: ProjectAccess,
  input: Record<string, unknown>, exec: ToolRunContext,
): Promise<string> {
  const subprocess = ctx.get('subprocess')
  if (!exec.agent || !(subprocess instanceof LocalSubprocessRuntime)) {
    throw new HarnessError('Restricted execution requires a local process service.', 'CONTEXT_MODE_RESTRICTED_UNAVAILABLE')
  }
  const { language, commands, queries, timeoutMs } = parseCommands(exec.name, input)
  const cwd = await realpath(access.directory)
  const budget = Math.min(timeoutMs ?? config.executionTimeoutMs, config.executionTimeoutMs)
  const deadline = performance.now() + budget
  const output: string[] = []
  let remaining = config.executionMaxBytes
  for (const code of commands) {
    const time = Math.ceil(deadline - performance.now())
    if (time <= 0) throw new HarnessError('The batch timed out.', 'CONTEXT_MODE_RESTRICTED_TIMEOUT')
    const { stdout, stderr, exitCode } = await runRestricted(subprocess, {
      language, code, cwd, roots: [access], excludedRoots: access.excludedRoots,
      ...access.file === undefined ? {} : { file: access.file },
      signal: exec.signal, timeoutMs: time, graceMs: config.executionGraceMs, maxOutputBytes: remaining,
    })
    const label = exec.name === 'ctx_batch' ? `$ ${code}\n` : ''
    const failure = exitCode === 0 ? '' : `\n[exit code: ${exitCode}]`
    const text = `${label}${stdout}${stderr ? `\n${stderr}` : ''}${failure}`
    remaining -= Buffer.byteLength(text) + (output.length ? 1 : 0)
    if (remaining < 0) throw new HarnessError('Reduce the command output.', 'CONTEXT_MODE_RESTRICTED_OUTPUT')
    output.push(text)
  }
  const text = output.join('\n')
  const target = { directory: access.directory, session: exec.agent.session.id, callId: exec.callId }
  const source = `${exec.name}:${exec.callId}`
  if (exec.name === 'ctx_batch' || (queries.length && Buffer.byteLength(text) >= config.replaceTriggerBytes)) {
    return (await engine.call('analyze', { ...target, text, queries, label: source }, exec.signal)).text
  }
  const { replacement } = await engine.call('after', {
    ...target, tool: 'bash', input: { command: commands[0] }, text, label: source, isError: false,
    ...access.workspaceId === undefined ? {} : { workspaceId: access.workspaceId },
  }, exec.signal)
  return replacement ?? text
}
