/** 项目索引的工具说明和会话提示。 */
import type { UpstreamToolSchema } from './upstream.ts'

/**
 * 参数示例同时适用于直接调用和 run_code 中的工具绑定。
 * @param schema 上游工具定义。
 * @returns 当前执行环境支持的操作和参数。
 */
export function toolDescription(schema: UpstreamToolSchema): string {
  switch (schema.name) {
    case 'ctx_batch':
      return 'Search the combined output of read-only shell commands without network access. '
        + 'Example: {commands:["git status --short","git diff --stat"],queries:["src"]}.'
    case 'ctx_execute':
      return 'Run a foreground script in a read-only project sandbox without network access. Print only the answer. '
        + 'Example: {language:"shell",code:"git rev-list --count HEAD"}. Languages: shell, javascript, typescript, python. '
        + 'Use file for a local path exposed as CTX_FILE and intent to search large output.'
    case 'ctx_search':
      return 'Search indexed output and documents, not live files. Example: {queries:["timeout","retry"]}. '
        + 'Filter by source, or use queries:[""] with source to page through it using offset. '
        + 'Scope defaults to worktree; use scope:"session" for this session. For sort:"timeline", page with after.'
    default:
      return schema.description
  }
}

/**
 * 上游把压缩后的会话状态和固定工具建议放在同一段里；只保留状态块。
 * @param texts 上游返回的系统提示。
 * @param executionTools 当前环境是否提供受限执行。
 * @returns 会话状态和适用于当前项目的工具选择建议。
 */
export function contextModeInstructions(texts: readonly string[], executionTools: boolean): string {
  const state = texts.find(text => text.startsWith('<context_mode_state '))
  const end = '</context_mode_state>'
  const guidance = [
    'For small results and edits, use the usual tools.',
    ...(executionTools
      ? ['For large output, prefer ctx_batch to find matches across commands or ctx_execute to compute an answer.']
      : []),
    'Use ctx_search to revisit indexed output instead of repeating the work.',
  ].join(' ')
  if (!state) return guidance
  const index = state.lastIndexOf(end)
  return index < 0 ? guidance : `${state.slice(0, index + end.length)}\n\n${guidance}`
}
