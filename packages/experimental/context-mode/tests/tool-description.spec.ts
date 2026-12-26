/** 验证模型看到的工具参数示例和会话恢复内容。 */
import { expect, it } from 'vitest'
import { contextModeInstructions, toolDescription } from '../src/tool-description.ts'

it('shows arguments for large-output tools without changing unrelated descriptions', () => {
  const descriptions = ['ctx_batch', 'ctx_execute', 'ctx_search', 'ctx_index'].map(name =>
    toolDescription({ name, description: 'Original description', parameters: {} }))
  expect(descriptions).toMatchInlineSnapshot(`
    [
      "Search the combined output of read-only shell commands without network access. Example: {commands:["git status --short","git diff --stat"],queries:["src"]}.",
      "Run a foreground script in a read-only project sandbox without network access. Print only the answer. Example: {language:"shell",code:"git rev-list --count HEAD"}. Languages: shell, javascript, typescript, python. Use file for a local path exposed as CTX_FILE and intent to search large output.",
      "Search indexed output and documents, not live files. Example: {queries:["timeout","retry"]}. Filter by source, or use queries:[""] with source to page through it using offset. Scope defaults to worktree; use scope:"session" for this session. For sort:"timeline", page with after.",
      "Original description",
    ]
  `)
})

it('suggests only available tools and keeps compacted session state instead of generic startup advice', () => {
  const state = `<context_mode_state session="sample" upto="1">
now: Check the widget.
</context_mode_state>`
  const startup = 'Call ctx_resume.\n\nUse ctx_execute.'
  expect(contextModeInstructions([startup], true)).toMatchInlineSnapshot('"For small results and edits, use the usual tools. For large output, prefer ctx_batch to find matches across commands or ctx_execute to compute an answer. Use ctx_search to revisit indexed output instead of repeating the work."')
  const searchOnly = contextModeInstructions([startup], false)
  expect(searchOnly).toMatchInlineSnapshot('"For small results and edits, use the usual tools. Use ctx_search to revisit indexed output instead of repeating the work."')
  expect(contextModeInstructions([`${state}\n\nUse ctx_execute.`], false)).toBe(`${state}\n\n${searchOnly}`)
})
