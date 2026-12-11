import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { TOOL_ABORTED } from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolTasks from '@deepseek-ai/dsh-tool-jobs'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'

const spillDir = mkdtempSync(join(tmpdir(), 'dsh-tool-bash-preserve-spec-'))

async function setup() {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalJobRegistry, { pumpPollMs: 25 })
  await ctx.plugin(ToolTasks)
  await ctx.plugin(LocalSubprocessRuntime)
  ;(ctx.subprocess as LocalSubprocessRuntime).internals = { spillDir }
  await ctx.plugin(BashEnvPlugin)
  await ctx.plugin(LocalBashExecutor, { timeoutMs: 10_000, graceMs: 200 })
  await ctx.plugin(ToolBash)
  return ctx
}

async function until<T>(read: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached before timeout')
}

function textOf(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
}

describe('foreground-to-background bash preservation (#10)', () => {
  it('preserves a live bash command as a background job on backgroundRunningTools turn abort', async () => {
    const ctx = await setup()
    try {
      const controller = new AbortController()
      const callPromise = executeToolFixture(ctx, {
        signal: controller.signal,
        callId: brandString<ToolCallId>('preserve-abort-1'),
        name: 'bash',
        arguments: {
          description: 'Emit ready, sleep briefly, then emit done',
          command: 'echo ready; sleep 0.4; echo finished-after-abort',
          timeoutMs: 5_000,
        },
      })

      const job = await until(() => {
        const listed = ctx.jobs.list()
        if (listed.length === 0) return undefined
        const read = ctx.jobs.readAt(listed[0]!.id, 0)
        return read.chunks.some(c => c.text.includes('ready')) ? listed[0] : undefined
      })

      controller.abort({ kind: 'user', backgroundRunningTools: true })

      const result = await callPromise
      expect(result.isError).toBe(false)
      const value = (result as { value?: { kind?: string; promotionReason?: string; jobId?: string } }).value
      expect(value?.kind).toBe('promoted')
      expect(value?.promotionReason).toBe('turn_abort')
      expect(value?.jobId).toBe(job.id)
      expect(textOf(result)).toContain(`[turn interrupted; command preserved in background job ${job.id}]`)

      // Process stays alive and settles cleanly in the background.
      const settled = await ctx.jobs.wait(job.id, 5_000)
      expect(settled.status).toBe('completed')
      const remaining = ctx.jobs.read(job.id)
      expect(remaining.chunks.map(c => c.text).join('')).toContain('finished-after-abort')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('promotes a live foreground bash command on explicit user requestBackground()', async () => {
    const ctx = await setup()
    try {
      const controller = new AbortController()
      const callPromise = executeToolFixture(ctx, {
        signal: controller.signal,
        callId: brandString<ToolCallId>('preserve-user-1'),
        name: 'bash',
        arguments: {
          description: 'Emit start, wait, then emit complete',
          command: 'echo started; sleep 0.4; echo completed-in-bg',
          timeoutMs: 5_000,
        },
      })

      const job = await until(() => {
        const listed = ctx.jobs.list()
        if (listed.length === 0) return undefined
        const read = ctx.jobs.readAt(listed[0]!.id, 0)
        return read.chunks.some(c => c.text.includes('started')) ? listed[0] : undefined
      })

      expect(ctx.jobs.requestBackground(job.id, undefined, 'user')).toBe('requested')

      const result = await callPromise
      expect(result.isError).toBe(false)
      const value = (result as { value?: { kind?: string; promotionReason?: string; jobId?: string } }).value
      expect(value?.kind).toBe('promoted')
      expect(value?.promotionReason).toBe('user')
      expect(value?.jobId).toBe(job.id)
      expect(textOf(result)).toContain(`[moved to background job ${job.id} by user request]`)

      const settled = await ctx.jobs.wait(job.id, 5_000)
      expect(settled.status).toBe('completed')
      const remaining = ctx.jobs.read(job.id)
      expect(remaining.chunks.map(c => c.text).join('')).toContain('completed-in-bg')
      expect(ctx.jobs.requestBackground(job.id, undefined, 'user')).toBe('already-finished')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('still hard-kills on regular abort and disposed abort even when backgroundRunningTools is set', async () => {
    const ctx = await setup()
    try {
      for (const reason of [{ kind: 'user' }, { kind: 'disposed', backgroundRunningTools: true }]) {
        const controller = new AbortController()
        const callPromise = executeToolFixture(ctx, {
          signal: controller.signal,
          callId: brandString<ToolCallId>(`kill-abort-${reason.kind}`),
          name: 'bash',
          arguments: {
            description: 'Sleep long enough to be aborted',
            command: 'echo alive; sleep 5',
            timeoutMs: 10_000,
          },
        })

        await until(() => {
          const listed = ctx.jobs.list()
          if (listed.length === 0) return undefined
          const read = ctx.jobs.readAt(listed[0]!.id, 0)
          return read.chunks.some(c => c.text.includes('alive')) ? listed[0] : undefined
        })

        controller.abort(reason)

        const result = await callPromise
        expect(result.isError).toBe(true)
        expect(result.error?.info?.code).toBe(TOOL_ABORTED)
        // Hard-killed job is removed so no live job leaks behind.
        expect(ctx.jobs.list()).toEqual([])
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
