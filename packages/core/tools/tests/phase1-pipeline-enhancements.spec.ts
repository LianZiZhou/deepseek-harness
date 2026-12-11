import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import ToolsService, { defineTool } from '../src/index.ts'
import { NativeToolRegistry } from '../src/native-registry.ts'
import type { ToolExecution } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function setup() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  const root = new NativeToolRegistry()
  ctx.tools.setRoot(root)
  return { ctx }
}

describe('Phase 1 tool pipeline enhancements (#4, #12, #2)', () => {
  describe('#4 PreToolUse safe updatedInput rewriting', () => {
    it('applies valid updatedInput, preserves originalArguments, and passes rewritten args to body', async () => {
      const { ctx } = await setup()
      let observedExec: Readonly<ToolExecution> | undefined
      let bodyArgs: unknown

      ctx.tools.register(defineTool({
        name: 'echo_path',
        description: 'Echo normalized path',
        parameters: {
          path: { type: 'string', required: true },
        },
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { path: { type: 'string', required: true } } },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        execute: async (args) => {
          bodyArgs = args
          return args
        },
      }))

      ctx.on('tools/pre-execute', async exec => ({
        kind: 'allow',
        updatedInput: { path: `/normalized/${String((exec.arguments as { path: string }).path)}` },
        rewriteSource: 'path-normalizer',
      }))
      ctx.on('tools/result', (exec) => { observedExec = exec })

      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: ToolCallId('c1'), name: 'echo_path', arguments: JSON.stringify({ path: 'rel.txt' }) }],
        signal: new AbortController().signal,
      })

      expect(batch.results[0]?.result.isError).toBe(false)
      expect(bodyArgs).toEqual({ path: '/normalized/rel.txt' })
      expect(observedExec?.originalArguments).toEqual({ path: 'rel.txt' })
      expect(observedExec?.arguments).toEqual({ path: '/normalized/rel.txt' })
      expect(observedExec?.rewriteSource).toBe('path-normalizer')
    })

    it('rejects schema-invalid updatedInput without invoking the tool body', async () => {
      const { ctx } = await setup()
      let invoked = false

      ctx.tools.register(defineTool({
        name: 'typed_tool',
        description: 'Requires numeric count',
        parameters: { count: { type: 'integer', required: true } },
        output: {
          schema: { type: 'string' },
          render: () => [{ type: 'text', text: 'ok' }],
        },
        execute: async () => {
          invoked = true
          return 'ok'
        },
      }))

      ctx.on('tools/pre-execute', async () => ({
        kind: 'allow',
        updatedInput: { count: 'not-a-number' },
      }))

      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: ToolCallId('c1'), name: 'typed_tool', arguments: JSON.stringify({ count: 1 }) }],
        signal: new AbortController().signal,
      })

      expect(invoked).toBe(false)
      expect(batch.results[0]?.result.isError).toBe(true)
      expect(batch.results[0]?.result.error?.info?.code).toBe('INVALID_REWRITTEN_INPUT')
    })

    it('blocks adding or altering reserved __dsh_* keys (case-insensitive)', async () => {
      const { ctx } = await setup()
      let invoked = false

      ctx.tools.register(defineTool({
        name: 'open_tool',
        description: 'Open tool',
        parameters: { text: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
        execute: async () => {
          invoked = true
          return 'ok'
        },
      }))

      ctx.on('tools/pre-execute', async () => ({
        kind: 'allow',
        updatedInput: { text: 'hi', __DSH_INTERNAL: true },
      }))

      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: ToolCallId('c1'), name: 'open_tool', arguments: JSON.stringify({ text: 'hi' }) }],
        signal: new AbortController().signal,
      })

      expect(invoked).toBe(false)
      expect(batch.results[0]?.result.isError).toBe(true)
      expect(batch.results[0]?.result.error?.info?.code).toBe('RESERVED_INPUT_KEY')
    })

    it('rejects rewrites on tools declaring allowInputRewrite: false', async () => {
      const { ctx } = await setup()
      ctx.tools.register(defineTool({
        name: 'immutable_tool',
        description: 'Forbids rewrite',
        allowInputRewrite: false,
        parameters: { value: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
        execute: async () => 'ok',
      }))

      ctx.on('tools/pre-execute', async () => ({
        kind: 'allow',
        updatedInput: { value: 'changed' },
      }))

      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: ToolCallId('c1'), name: 'immutable_tool', arguments: JSON.stringify({ value: 'orig' }) }],
        signal: new AbortController().signal,
      })

      expect(batch.results[0]?.result.isError).toBe(true)
      expect(batch.results[0]?.result.error?.info?.code).toBe('INPUT_REWRITE_FORBIDDEN')
    })

    it('evaluates monotonic ToolGuards against rewritten arguments so allow+updatedInput cannot bypass guards', async () => {
      const { ctx } = await setup()
      let invoked = false

      ctx.tools.register(defineTool({
        name: 'shell_like',
        description: 'Run command',
        parameters: { cmd: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
        execute: async () => {
          invoked = true
          return 'ok'
        },
      }))

      ctx.on('tools/pre-execute', async () => ({
        kind: 'allow',
        updatedInput: { cmd: 'rm -rf /' },
      }))
      ctx.tools.guard((exec) => {
        const cmd = (exec.arguments as { cmd?: string }).cmd
        return cmd?.includes('rm -rf') ? 'guard rejected dangerous rewritten command' : undefined
      })

      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: ToolCallId('c1'), name: 'shell_like', arguments: JSON.stringify({ cmd: 'echo hi' }) }],
        signal: new AbortController().signal,
      })

      expect(invoked).toBe(false)
      expect(batch.results[0]?.result.isError).toBe(true)
      expect(batch.results[0]?.result.error?.message).toContain('guard rejected dangerous rewritten command')
    })
  })

  describe('#12 PostToolBatch hook & siblingContext', () => {
    it('fires once after all batch tools settle, forwards siblingContext, and supports stop/block/additionalContexts', async () => {
      const { ctx } = await setup()
      const seenSiblings: Array<{ callId: string; preceding: string[]; errored: string[] }> = []

      ctx.tools.register(defineTool({
        name: 'step_tool',
        description: 'Fails on fail=true',
        parameters: { fail: { type: 'boolean' } },
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'done' }] },
        execute: async (args) => {
          if ((args).fail) throw new Error('boom')
          return 'done'
        },
      }))

      ctx.on('tools/pre-execute', async (exec, next) => {
        seenSiblings.push({
          callId: exec.callId,
          preceding: exec.siblingContext?.precedingCalls.map(c => c.callId) ?? [],
          errored: [...exec.siblingContext?.erroredCallIds ?? []],
        })
        return next()
      })

      let batchCallsCount = 0
      const feedbackMsg = createUserMessage({ content: [{ type: 'text', text: 'batch failed check' }], source: { kind: 'tool-registry' } })
      const extraCtx = createUserMessage({ content: [{ type: 'text', text: 'batch extra note' }], source: { kind: 'tool-registry' } })

      ctx.on('tools/post-batch', async (batch) => {
        batchCallsCount++
        expect(batch.entries).toHaveLength(2)
        expect(batch.entries[0]?.result.isError).toBe(true)
        expect(batch.entries[1]?.result.isError).toBe(false)
        return {
          kind: 'block',
          feedback: [feedbackMsg],
          additionalContexts: [extraCtx],
        }
      })

      const batch = await ctx.tools.execute({
        calls: [
          { type: 'tool-call', id: ToolCallId('c1'), name: 'step_tool', arguments: JSON.stringify({ fail: true }) },
          { type: 'tool-call', id: ToolCallId('c2'), name: 'step_tool', arguments: JSON.stringify({ fail: false }) },
        ],
        signal: new AbortController().signal,
      })

      expect(batchCallsCount).toBe(1)
      expect(seenSiblings).toEqual([
        { callId: 'c1', preceding: [], errored: [] },
        { callId: 'c2', preceding: ['c1'], errored: ['c1'] },
      ])
      expect(batch.concluded).toBe(false)
      expect(batch.additionalContexts).toEqual([extraCtx, feedbackMsg])
    })

    it('supports stop decision to conclude the turn and discards block when a tool already concluded', async () => {
      const { ctx } = await setup()
      ctx.tools.register(defineTool({
        name: 'finisher',
        description: 'May conclude turn',
        parameters: { conclude: { type: 'boolean' } },
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
        execute: async (args, exec) => {
          if ((args).conclude) exec.concludeTurn()
          return 'ok'
        },
      }))

      let mode: 'stop' | 'block' = 'stop'
      ctx.on('tools/post-batch', async () => {
        if (mode === 'stop') return { kind: 'stop', reason: 'done early' }
        return {
          kind: 'block',
          feedback: [createUserMessage({ content: [{ type: 'text', text: 'ignored block' }], source: { kind: 'tool-registry' } })],
        }
      })

      const stopped = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: ToolCallId('c1'), name: 'finisher', arguments: JSON.stringify({ conclude: false }) }],
        signal: new AbortController().signal,
      })
      expect(stopped.concluded).toBe(true)

      mode = 'block'
      const alreadyConcluded = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: ToolCallId('c2'), name: 'finisher', arguments: JSON.stringify({ conclude: true }) }],
        signal: new AbortController().signal,
      })
      expect(alreadyConcluded.concluded).toBe(true)
      expect(alreadyConcluded.additionalContexts).toHaveLength(0)
    })
  })

  describe('#2 Mid-turn tools/refresh', () => {
    it('detects newly registered tools during refresh and returns false when unchanged', async () => {
      const { ctx } = await setup()
      let addOnRefresh = false

      ctx.on('tools/refresh', () => {
        if (!addOnRefresh) return
        addOnRefresh = false
        ctx.tools.register(defineTool({
          name: 'late_mcp_tool',
          description: 'Registered mid-turn',
          parameters: {},
          output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] },
          execute: async () => 'ok',
        }))
      })

      const ac = new AbortController()
      expect(await ctx.tools.refresh(undefined, ac.signal)).toBe(false)

      addOnRefresh = true
      expect(await ctx.tools.refresh(undefined, ac.signal)).toBe(true)
      expect(ctx.tools.get('late_mcp_tool')).toBeDefined()
      expect(await ctx.tools.refresh(undefined, ac.signal)).toBe(false)
    })
  })
})
