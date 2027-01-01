/** 供模型处理同步冲突的工具和会话提示。 */
import { ToolArgsError, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type { SyncConflict, SyncResolution } from './types.ts'

/** 工具名。 */
export const CONFLICT_TOOL = 'ctx_conflicts'
/** 每一侧从首个不同处开始显示的字符数。 */
const EXCERPT = 2_000
/** 一次列出的冲突数，其余在处理后继续列出。 */
const PAGE = 10

const input = z.object({ resolutions: z.array(z.object({ id: z.string().min(1), keep: z.enum(['dsh', 'shared']) })).min(1).optional() })

/** 工具对当前会话目录执行的操作。 */
export interface ConflictAccess {
  list(exec: ToolRunContext): Promise<readonly SyncConflict[]>
  resolve(exec: ToolRunContext, resolutions: readonly SyncResolution[]): Promise<void>
}

function excerpt(text: string, other: string): string {
  let at = 0
  while (at < text.length && text[at] === other[at]) at++
  const start = Math.max(0, text.lastIndexOf('\n', at) + 1)
  return `${start > 0 ? '…\n' : ''}${text.slice(start, start + EXCERPT)}${start + EXCERPT < text.length ? '\n…' : ''}`
}

function describe(item: SyncConflict): string {
  const side = (name: 'dsh' | 'shared') => {
    const { agent, createdAt, bytes, text } = item[name]
    const other = item[name === 'dsh' ? 'shared' : 'dsh'].text
    return `<${name} program=${JSON.stringify(agent)} indexed="${new Date(createdAt).toISOString()}" bytes="${bytes}">\n${excerpt(text, other)}\n</${name}>`
  }
  return `id: ${item.id}\n${item.kind === 'path' ? 'file' : 'url'}: ${item.label}\n${side('dsh')}\n${side('shared')}`
}

/**
 * 冲突列表，从首个不同处开始显示两侧正文。
 * @param conflicts - 等待处理的冲突。
 * @returns 模型可读的文本。
 */
export function conflictText(conflicts: readonly SyncConflict[]): string {
  if (conflicts.length === 0) return 'No conflicts.'
  const more = conflicts.length > PAGE ? `\n\n${conflicts.length - PAGE} more after these are settled.` : ''
  return `${conflicts.length} conflict(s). Each side starts at the first difference.\n\n${conflicts.slice(0, PAGE).map(describe).join('\n\n')}${more}`
}

/**
 * 会话开始时的冲突提示。
 * @param count - 当前目录等待处理的冲突数。
 * @returns 系统提示中的一段。
 */
export function conflictNotice(count: number): string {
  return `${count} indexed document(s) of this project differ between DSH's index and the context-mode index shared with other agents. Settle them with ${CONFLICT_TOOL} before you rely on ctx_search results for those documents. The user has delegated this choice to you.`
}

/**
 * 定义处理冲突的工具。
 * @param access - 对当前会话目录的读取和写入。
 * @returns 可登记的工具。
 */
export function conflictTool(access: ConflictAccess): ToolDefinition {
  return {
    name: CONFLICT_TOOL,
    description: 'List or settle indexed documents whose text differs between this index and the one shared with other agents. '
      + 'Call it without arguments to list them. Keep the side that matches the current file or page; read the file when unsure, and otherwise keep the newer one. '
      + 'Example: {resolutions:[{id:"3f9a…",keep:"shared"}]}. The other side is replaced in the index only; project files do not change.',
    parameters: {
      type: 'object',
      properties: {
        resolutions: {
          type: 'array', minItems: 1,
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, keep: { type: 'string', enum: ['dsh', 'shared'] } },
            required: ['id', 'keep'], additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    host: 'independent',
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] },
    execute: async (args, exec) => {
      const parsed = input.safeParse(args ?? {})
      if (!parsed.success) throw new ToolArgsError(['Provide resolutions as a nonempty list of {id, keep}, with keep "dsh" or "shared".'])
      if (parsed.data.resolutions !== undefined) await access.resolve(exec, parsed.data.resolutions)
      return conflictText(await access.list(exec))
    },
  }
}
