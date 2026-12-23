// @vitest-environment jsdom
/** `/restart` 只在 Desktop 注册，在当前会话运行时也立即交给桌面壳，不读取命令目录，也不向 Host 提交内容。 */
import { Context } from '@deepseek-ai/cordis'
import { makeTranslate, TestRemote, TestSessions } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { CommandContribution } from '@deepseek-ai/dsh-client-ui-commands/client'
import { CommandUiRuntime } from '@deepseek-ai/dsh-client-ui-commands/src/client/service.ts'
import type { InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import { IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { registerRestartCommand } from '../src/client/restart-command.ts'
import { UpdateHint, type UpdateHintInjected } from '../src/client/UpdateHint.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { DesktopUpdateBridge } from '../src/types.ts'

const SESSION = { sessionId: 's1' as SessionId }
const assembled = createClientTest({ roster: webApp })
/** The whole roster's first boot pays the cold module transform of every plugin package. */
const COLD_BOOT_TIMEOUT_MS = 60_000

/** A named contribution is refused while another one holds the name. */
function commandTaken(commandUi: CommandUiRuntime, name: string): boolean {
  const probe: CommandContribution = { name, available: () => false, ui: { kind: 'action', run: () => {} } }
  try {
    commandUi.register(probe)()
    return false
  } catch (error) {
    expect(String(error)).toContain(`duplicate contribution for /${name}`)
    return true
  }
}

describe('registration in the assembled client', () => {
  assembled('adds /restart and the hint only with the Desktop bridge, and both restart through it', async ({ start }) => {
    const restart = vi.fn(async () => {})
    const updates: DesktopUpdateBridge = {
      status: async () => ({ core: { current: '1.0.0', phase: 'idle' } }),
      check: async () => {}, open: async () => {}, restart, setPreferences: async () => {}, subscribe: () => () => {},
    }
    vi.stubGlobal('dshDesktop', { protocolVersion: 1, updates })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const c = await start()
    expect(commandTaken(c.ctx.commandUi, 'restart')).toBe(true)
    const dock = c.ctx.slots.entries('conversation.composer.dock')
    expect(dock.map(entry => [entry.options.id, entry.options.order])).toEqual([['activity', 0], ['usage', 1], ['desktop-update', 2]])
    const hint = dock.find(entry => entry.component === UpdateHint)!
    expect(hint.locale).toBe('settings')
    const inject = hint.inject as (() => UpdateHintInjected) & NonNullable<typeof hint.inject>
    inject().restart()
    expect(restart).toHaveBeenCalledOnce()
    await c.unload('@deepseek-ai/dsh-client-ui-settings-general')
    expect(commandTaken(c.ctx.commandUi, 'restart')).toBe(false)
    expect(c.ctx.slots.entries('conversation.composer.dock').map(entry => entry.options.id)).toEqual(['activity', 'usage'])
  }, COLD_BOOT_TIMEOUT_MS)

  assembled('adds neither in a browser', async ({ start }) => {
    const c = await start()
    expect(commandTaken(c.ctx.commandUi, 'restart')).toBe(false)
    expect(c.ctx.slots.entries('conversation.composer.dock').map(entry => entry.options.id)).toEqual(['activity', 'usage'])
  }, COLD_BOOT_TIMEOUT_MS)
})

describe('invocation', () => {
  /** The production command service over a Session that is still running a turn. */
  async function bench(dictionary: typeof zh | typeof en = zh) {
    const ctx = new Context()
    let source: InputTriggerSource | undefined
    ctx.provide('inputTriggers', { registerSource: (next: InputTriggerSource) => { source = next; return () => {} } })
    ctx.provide('locale', { bind: () => (key: string) => key })
    const sessions = new TestSessions(async (action) => { await action() }, ctx)
    ctx.provide('sessions', sessions)
    await sessions.add({ id: SESSION.sessionId, snapshot: { running: true } })
    const commands = { list: vi.fn(async () => ok([])), execute: vi.fn(async () => ok(undefined)) }
    Object.assign(new TestRemote(ctx), { commands })
    ctx.provide('remote:commands', commands)
    onTestFinished(async () => { await sessions.disposeScopes(); await ctx.fiber.dispose() })
    const restart = vi.fn()
    // The command waits for the command service.
    const owner = ctx.plugin({
      name: 'restart-owner',
      apply: (scope: Context) => { registerRestartCommand(scope, makeTranslate(dictionary), restart) },
    })
    await ctx.plugin(CommandUiRuntime).await()
    await vi.waitFor(() => { expect(commandTaken(ctx.get('commandUi') as CommandUiRuntime, 'restart')).toBe(true) })
    const consumed = vi.fn((): true => true)
    const binding = sessions.retainFor(ctx, SESSION.sessionId).binding
    binding.ctx.on('slash/input-consume-token', consumed)
    return { ctx, owner, source: source!, commands, consumed, restart }
  }

  it('runs a typed /restart at once and submits nothing', async () => {
    const { source, commands, consumed, restart } = await bench()
    const outcome = await source.matchEnter!(SESSION, '/restart', new AbortController().signal, { attachments: 1 })
    expect(outcome).toBe('handled')
    expect(restart).toHaveBeenCalledOnce()
    expect(consumed).toHaveBeenCalledExactlyOnceWith({ guard: { kind: 'bare-token', token: '/restart' } })
    expect(commands.list).not.toHaveBeenCalled()
    expect(commands.execute).not.toHaveBeenCalled()
  })

  it.each([[zh, '更新'], [zh, '重启'], [en, 'update'], [en, 'rest']])('is found in the menu by name or label and runs when picked', async (dictionary, query) => {
    const { source, commands, restart } = await bench(dictionary)
    const rows = await source.candidates(SESSION, { query, position: 'leading', drilled: false, signal: new AbortController().signal })
    const row = rows.find(candidate => candidate.name === 'restart')!
    expect(row).toMatchObject({
      label: dictionary['desktop.restart.label'], description: dictionary['desktop.restart.description'], icon: IconRefreshOutlineRegular,
    })
    expect(source.onPick({
      candidate: row, session: SESSION, position: 'leading', via: 'menu', action: 'pick', span: { start: 0, end: 5, draftRev: 1 },
    })).toBe('handled')
    expect(restart).toHaveBeenCalledOnce()
    expect(commands.execute).not.toHaveBeenCalled()
  })

  it('leaves the menu with its owner', async () => {
    const { ctx, owner } = await bench()
    await owner.dispose()
    expect(commandTaken(ctx.get('commandUi') as CommandUiRuntime, 'restart')).toBe(false)
  })
})
