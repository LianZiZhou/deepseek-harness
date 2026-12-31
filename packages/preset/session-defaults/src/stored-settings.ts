/** 保存在本插件配置里的全部层：读取、检查，以及通过设置服务写回当前 profile。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import { SettingsConflictError } from '@deepseek-ai/dsh-settings'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { orderProblem, tidySettings } from './resolve.ts'
import type { SessionDefaultsSettings } from './types.ts'

/** 配置编辑器拒绝写入时的说明；更高的配置层固定了这些值时没有专门的错误类型。 */
const OVERRIDDEN = /is overridden by a home patch or command-line overlay/

/** 保存各层的配置字段。 */
export type StoredSettingsConfig = { readonly [Field in keyof SessionDefaultsSettings]: Volatile<SessionDefaultsSettings[Field]> }

/** 正在使用的设置和它的版本。 */
export class StoredSettings {
  private inUse: SessionDefaultsSettings

  /**
   * @param ctx - 服务自己的上下文。
   * @param config - 保存各层的配置字段，运行中可能更新。
   * @param entryId - 配置所属的 Loader 条目，也是写入时使用的名字。
   */
  constructor(private readonly ctx: Context, private readonly config: StoredSettingsConfig, private readonly entryId: string) {
    this.inUse = this.read()
  }

  /** 正在使用的全部层。 */
  get current(): SessionDefaultsSettings {
    return this.inUse
  }

  /** 当前版本；没有设置服务时为 0。 */
  get revision(): number {
    return this.ctx.get('settings')?.describe().find(entry => entry.ns === this.entryId)?.revision ?? 0
  }

  /** 部署是否有设置服务。 */
  get writable(): boolean {
    return this.ctx.get('settings') !== undefined
  }

  /**
   * 换用配置里的新内容；层的次序不可用时继续使用之前的设置。
   * @returns 不可用的原因。
   */
  reload(): string | undefined {
    const next = this.read()
    const problem = orderProblem(next.order)
    if (problem === undefined) this.inUse = next
    return problem
  }

  /**
   * 整理并保存全部层。
   * @param settings - 新的设置。
   * @param expectedRevision - 编辑所依据的版本。
   * @throws RemoteError `session-defaults/conflict` 或 `session-defaults/read-only`。
   */
  async write(settings: SessionDefaultsSettings, expectedRevision: number): Promise<void> {
    const service = this.ctx.get('settings')
    if (service === undefined) throw readOnly('this deployment composes no settings service')
    const next = tidySettings(settings)
    try {
      await service.mutate(this.entryId, [
        { op: 'set', path: ['order'], value: next.order },
        { op: 'set', path: ['user'], value: next.user },
        { op: 'set', path: ['groups'], value: next.groups },
        { op: 'set', path: ['workspaces'], value: next.workspaces },
        { op: 'set', path: ['providers'], value: next.providers },
      ], expectedRevision)
    } catch (error) {
      if (error instanceof SettingsConflictError) {
        throw new RemoteError('session-defaults/conflict', 'session-defaults: the settings changed since they were read',
          { revision: this.revision }, { cause: error })
      }
      if (error instanceof Error && OVERRIDDEN.test(error.message)) {
        throw readOnly('the settings are set in the home patch ($DSH_HOME/cordis.patch.yml) or a --patch overlay; edit them there', error)
      }
      throw error
    }
  }

  private read(): SessionDefaultsSettings {
    const { order, user, groups, workspaces, providers } = this.config
    return { order: order.get(), user: user.get(), groups: groups.get(), workspaces: workspaces.get(), providers: providers.get() }
  }
}

function readOnly(reason: string, cause?: unknown): RemoteError<'session-defaults/read-only'> {
  return new RemoteError('session-defaults/read-only', `session-defaults: ${reason}`, { reason }, { cause })
}
