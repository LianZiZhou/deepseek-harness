/** 从真实的 profile 启动分层默认值服务，供设置的测试使用。 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import ScenarioKitStore, { type ScenarioKit } from '@deepseek-ai/dsh-scenario-kits'
import SessionDefaultsService from '@deepseek-ai/dsh-session-defaults'
import Settings from '@deepseek-ai/dsh-settings'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { settled } from './harness.ts'

/**
 * 提供服务所依赖的、与设置无关的部分。
 * @param ctx - 服务将要装配到的上下文。
 * @param defaults - 现有设置给出的模式和推理强度，可以在之后修改。
 * @param defaults.mode - 默认的会话模式。
 * @param defaults.effort - 默认的推理强度。
 */
export function provideHost(ctx: Context, defaults: { mode?: string; effort?: string } = {}): void {
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'acme', model: 'small', ...defaults.effort === undefined ? {} : { reasoningEffort: defaults.effort } }),
  } as never)
  ctx.provide('agentPresets', { get defaultId() { return defaults.mode } } as never)
  ctx.provide('agents', { list: () => [], get: () => undefined } as never)
  ctx.provide('llm', {} as never)
  ctx.provide('permissionPresets', { defaultPreset: 'ask', names: ['ask', 'full'] } as never)
  ctx.provide('sessionProjections', { register: () => Promise.resolve({ stateOf: () => null }) } as never)
  ctx.provide('sessions', {} as never)
  const directory = join(ctx.get('profileContext')?.home ?? '', 'project')
  const workspace = { id: 'project', defaultEnvironmentId: 'project' }
  ctx.provide('workspaceRegistry', {
    list: () => [workspace],
    get: (id: string) => id === workspace.id ? workspace : undefined,
    environments: { mainDirectory: () => directory },
  } as never)
}

/** 场景套件在 bundle 和用户的 profile 里的配置；用户的配置取代整份 bundle 配置。 */
interface ComposedKits {
  readonly bundle: Partial<Pick<ScenarioKitConfig, 'kits' | 'projectDefaults'>>
  readonly user?: Partial<Pick<ScenarioKitConfig, 'kits' | 'projectDefaults'>>
}

/** 一份套件配置的内容。 */
interface ScenarioKitConfig {
  readonly kits: Record<string, ScenarioKit>
  readonly projectDefaults: Record<string, string>
}

/**
 * 从一个真实的 profile 启动服务。
 * @param options - 装配的内容。
 * @param options.config - bundle 给出的配置。
 * @param options.settings - 是否组合设置服务。
 * @param options.overlayPatch - 命令行叠加的补丁。
 * @param options.kits - 场景套件的配置。
 * @returns 装配结果；`patch` 读出用户的 profile 补丁。
 */
export async function profile(
  options: { config?: object; settings?: boolean; overlayPatch?: object[]; kits?: ComposedKits } = {},
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-session-defaults-settings-')))
  const dir = join(home, 'profiles', 'test')
  initProfile(dir, ['test-bundle'])
  const bundle = join(dir, 'node_modules', 'test-bundle')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(home, 'package.json'), '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'test-bundle', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: [
    ...options.settings === false ? [] : [{ id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' }],
    ...options.kits === undefined ? [] : [{ id: 'scenario-kits', name: 'cordis:kits', config: options.kits.bundle }],
    { id: 'session-defaults', name: 'cordis:defaults', config: options.config ?? {} },
  ] }]))
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  if (options.kits?.user !== undefined) {
    writeFileSync(join(dir, 'cordis.patch.yml'), JSON.stringify([{ id: 'scenario-kits', config: options.kits.user }]))
  }
  const overlayPaths = options.overlayPatch === undefined ? [] : [join(home, 'overlay.patch.yml')]
  for (const path of overlayPaths) writeFileSync(path, JSON.stringify(options.overlayPatch))
  const context: ProfileContext = {
    name: 'test', startedBundles: ['test-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlayPaths, telemetryDisabledEnv: undefined,
  }
  const defaults: { mode?: string; effort?: string } = {}
  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', context), (root) => {
    root.provide('profileContext', context)
    provideHost(root, defaults)
    Object.assign(root.loader.builtins, {
      editor: ConfigEditor, settings: Settings, defaults: SessionDefaultsService, kits: ScenarioKitStore,
    })
  })
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true })
  })
  const changed = vi.fn<() => void>()
  ctx.on('session-defaults/changed', changed)
  await settled()
  changed.mockClear()
  const project = join(home, 'project')
  mkdirSync(project)
  return { ctx, project, changed, defaults, patch: () => readFileSync(context.patchPath, 'utf8') }
}

/**
 * 取出一次调用被拒绝的原因。
 * @param call - 应当失败的 Remote 调用。
 * @returns 错误码和说明。
 */
export async function refusal(call: Promise<unknown>) {
  return remoteErrorOf(await call.catch((error: unknown) => error))
}
