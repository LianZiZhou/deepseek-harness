/**
 * The service as a deployment runs it: a real profile, the real Loader, and the real settings forms,
 * so a write reaches the service through the profile patch and the Loader.
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import Settings from '@deepseek-ai/dsh-settings'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import CompactionControlService from '@deepseek-ai/dsh-compaction-control'
import type { CompactionControlSettings } from '@deepseek-ai/dsh-compaction-control'

/** The id the shipped bundle gives this service, which settings writes address. */
export const ENTRY = 'compaction-control'

/** One booted deployment. */
export interface Harness {
  readonly ctx: Context
  readonly control: CompactionControlService
  /** Text of the profile patch, where the settings page stores its edits. */
  readonly stored: () => string
  /** Whether the entry of the service runs. */
  readonly active: () => boolean
}

/**
 * Boot the service from a bundle row.
 * @param config - raw config of the row.
 * @returns the deployment, disposed when the test ends.
 */
export async function harness(
  config: Partial<CompactionControlSettings> & { maxPromptLength?: number; progressFlushMs?: number } = {},
): Promise<Harness> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-compaction-control-')))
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
    { id: 'config-editor', name: 'cordis:editor' },
    { id: 'settings', name: 'cordis:settings' },
    { id: ENTRY, name: 'cordis:control', config },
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
      typert: TypertRegistry, llm: LlmRuntime, editor: ConfigEditor, settings: Settings, control: CompactionControlService,
    })
  })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const active = (): boolean => [...ctx.loader.entries()]
    .some(entry => entry.options.id === ENTRY && entry.fiber?.state === FiberState.ACTIVE)
  return {
    ctx, active,
    control: ctx.get('compactionControl') as CompactionControlService,
    stored: () => readFileSync(profile.patchPath, 'utf8'),
  }
}
