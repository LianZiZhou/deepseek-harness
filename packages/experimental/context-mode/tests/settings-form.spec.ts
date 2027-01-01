/** 插件页只编辑六个偏好字段，保存后由 Loader 重新应用整组设置。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SettingsForms from '@deepseek-ai/dsh-settings'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import ContextModeService from '../src/index.ts'

it('offers the Plugins form and reapplies project and tool preferences on save', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-context-mode-settings-'))
  const storageDir = join(home, 'storage')
  const ctx = new Context()
  try {
    await ctx.use(Loader)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    ctx.provide('typert', {})
    ctx.provide('workingDirectory', {})
    ctx.provide('profileContext', { home })
    ctx.provide('configEditor', {
      configuration: () => [...ctx.loader.entries()].map(entry => ({ entry, inherited: { storageDir }, override: {} })),
    })
    await ctx.use(SettingsForms)
    ctx.loader.builtins.contextMode = ContextModeService
    const id = await ctx.loader.create({ name: 'cordis:contextMode', config: { storageDir } })
    await ctx.loader.await()
    const entry = ctx.loader.resolve(id)
    await entry.fiber
    const form = () => ctx.settings.describe().find(row => row.ns === id)
    expect(form()?.autoGenerate).toBe(false)
    expect(form()?.value).toEqual({
      enabledByDefault: true, projectOverrides: [], gate: true, executionTools: true, instructions: true, replaceTriggerBytes: 4096,
      syncByDefault: false, syncOverrides: [], syncConflicts: 'ask',
    })
    expect(ctx.tools.get('ctx_execute')).toBeDefined()

    const directory = join(home, 'project')
    const projectOverrides = [{ directory, enabled: false }]
    await entry.update({ config: { storageDir, executionTools: false, projectOverrides } })
    await ctx.loader.await()
    expect(form()?.value).toMatchObject({ executionTools: false, projectOverrides })
    expect(ctx.tools.get('ctx_execute')).toBeUndefined()
    expect(ctx.tools.get('ctx_search')).toBeDefined()
    const status = await ctx.contextMode.status(new AbortController().signal)
    expect(status.workspaces.map(row => row.directory)).toContain(directory)
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
})
