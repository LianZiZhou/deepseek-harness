/** The service as a deployment runs it: a write from the settings page reaches it through the profile and the Loader. */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import Settings from '@deepseek-ai/dsh-settings'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import IdleContextService from '@deepseek-ai/dsh-idle-context'
import type { IdleContextSettings } from '@deepseek-ai/dsh-idle-context'

const ENTRY = 'idle-context'

/** Registry of a Host without live Agents; the settings need no Session. */
const NoAgents = {
  name: 'no-agents',
  apply: (ctx: Context) => { ctx.provide('agents', { get: () => undefined }) },
}

/** Boot the service from a bundle row. */
async function deploy(config: Partial<IdleContextSettings> = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-idle-context-')))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const dir = join(home, 'profiles', 'test')
  initProfile(dir, ['test-bundle'])
  const bundle = join(dir, 'node_modules', 'test-bundle')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(home, 'package.json'), '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({
    name: 'test-bundle', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: [
    { id: 'typert', name: 'cordis:typert' },
    { id: 'llm', name: 'cordis:llm' },
    { id: 'agents', name: 'cordis:agents' },
    { id: 'config-editor', name: 'cordis:editor' },
    { id: 'settings', name: 'cordis:settings' },
    { id: ENTRY, name: 'cordis:idle', config },
  ] }]))
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const profile: ProfileContext = {
    name: 'test', startedBundles: ['test-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlayPaths: [], telemetryDisabledEnv: undefined,
  }
  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (root) => {
    root.provide('profileContext', profile)
    root.provide('appReady', { onReady: (listener: () => void) => { listener(); return () => {} } })
    Object.assign(root.loader.builtins, {
      typert: TypertRegistry, llm: LlmRuntime, agents: NoAgents, editor: ConfigEditor, settings: Settings, idle: IdleContextService,
    })
  })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  return {
    ctx,
    stored: () => readFileSync(profile.patchPath, 'utf8'),
    active: () => [...ctx.loader.entries()].some(entry => entry.options.id === ENTRY && entry.fiber?.state === FiberState.ACTIVE),
  }
}

it('stores a rule of a model with the fields the user set', async () => {
  const { ctx, stored } = await deploy({ rule: { compact: true } })
  await ctx.settings.update(ENTRY, { providers: { anthropic: { models: { opus: { refresh: true, refreshFor: '2h' } } } } })
  expect(stored()).toContain('refreshFor: 2h')
})

it.each([
  ['rule', { rule: { refreshFor: 'forever' } }, /rule\.refreshFor is "forever".*from 1m to 7d, or unlimited/],
  ['rule', { rule: { cacheLifetime: '10s' } }, /rule\.cacheLifetime is "10s"/],
  ['size', { rule: { compactMinContext: '5k' } }, /rule\.compactMinContext is "5k".*0 for every conversation/],
  ['number', { rule: { refreshLimit: 1.5 } }, /rule\.refreshLimit is 1\.5/],
  ['provider', { providers: { a: { rule: { compactAfter: '1' } } } }, /providers\["a"\]\.rule\.compactAfter/],
  ['model', { providers: { a: { models: { b: { refreshLead: '1s' } } } } }, /providers\["a"\]\.models\["b"\]\.refreshLead/],
])('refuses a %s it cannot apply', async (_case, config, message) => {
  const { ctx, active } = await deploy()
  await expect(ctx.settings.update(ENTRY, config)).rejects.toThrow(message)
  expect(active()).toBe(true)
})
