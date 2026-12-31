/** 保存在本插件配置里的套件：读取、校验，以及通过设置服务写回当前 profile。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import { SettingsConflictError } from '@deepseek-ai/dsh-settings'
import type { SettingsDescriptor, SettingsPathOp } from '@deepseek-ai/dsh-settings'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { errorText, invalid, readOnly } from './errors.ts'
import { expandKit, parentsOf } from './expand.ts'
import { kitsViolation, ScenarioKitSchema, type KitLimits } from './schema.ts'
import type { ScenarioKit, ScenarioKitExpansion } from './types.ts'

/** The config editor's refusal when a home patch or overlay outranks the profile. */
const OVERRIDDEN = /is overridden by a home patch or command-line overlay/

/** 保存套件的配置字段。 */
export interface StoredKitsConfig {
  readonly kits: Volatile<Record<string, ScenarioKit>>
  readonly projectDefaults: Volatile<Record<string, string>>
}

/** 全部已保存的套件和各项目在本机的默认套件。 */
export class StoredKits {
  /**
   * @param ctx - 套件服务自己的上下文。
   * @param config - 保存套件的配置字段，运行中可能更新。
   * @param entryId - 配置所属的 Loader 条目，也是写入时使用的名字。
   * @param limits - 部署的上限。
   */
  constructor(
    private readonly ctx: Context,
    private readonly config: StoredKitsConfig,
    private readonly entryId: string,
    private readonly limits: KitLimits,
  ) {}

  /** 全部套件，以 id 为键。 */
  get all(): Readonly<Record<string, ScenarioKit>> {
    return this.config.kits.get()
  }

  /** 各工作区在本机的默认套件，以工作区 id 为键。 */
  get projectDefaults(): Readonly<Record<string, string>> {
    return this.config.projectDefaults.get()
  }

  /**
   * 判断套件是否已保存。
   * @param kit - 套件 id。
   * @returns 已保存时为 true。
   */
  has(kit: string): boolean {
    return Object.hasOwn(this.all, kit)
  }

  /**
   * 读取一个套件。
   * @param kit - 套件 id。
   * @returns 套件文档。
   * @throws RemoteError `scenario-kit/not-found`。
   */
  require(kit: string): ScenarioKit {
    const document = this.has(kit) ? this.all[kit] : undefined
    if (document === undefined) {
      throw new RemoteError('scenario-kit/not-found', `scenario kit "${kit}" is not stored`, { kit, available: Object.keys(this.all) })
    }
    return document
  }

  /**
   * 展开一个已保存的套件。
   * @param kit - 套件 id。
   * @returns 展开结果。
   * @throws RemoteError `scenario-kit/not-found` 或 `scenario-kit/invalid`。
   */
  expand(kit: string): ScenarioKitExpansion {
    this.require(kit)
    return expanded(this.all, kit)
  }

  /**
   * 按保存时的规则校验草稿并展开，不写入。
   * @param kit - 套件 id。
   * @param document - 暂存的完整套件。
   * @returns 展开结果。
   * @throws RemoteError `scenario-kit/invalid`。
   */
  expandDraft(kit: string, document: ScenarioKit): ScenarioKitExpansion {
    return expanded({ ...this.all, [kit]: this.parse(kit, document) }, kit)
  }

  /**
   * 展开全部已保存的套件。
   * @param draft - 代替或补充已保存套件的草稿，按保存时的规则校验。
   * @returns 展开结果，以套件 id 为键；不能展开的套件不列出。
   * @throws RemoteError `scenario-kit/invalid`，草稿不可用时。
   */
  expandAll(draft?: { readonly kit: string; readonly document: ScenarioKit }): Readonly<Record<string, ScenarioKitExpansion>> {
    const kits = draft === undefined ? this.all : { ...this.all, [draft.kit]: this.parse(draft.kit, draft.document) }
    return Object.fromEntries(Object.keys(kits).flatMap((kit) => {
      const expansion = expandKit(kits, kit)
      return expansion === undefined ? [] : [[kit, expansion]]
    }))
  }

  /**
   * 校验并保存一个套件。
   * @param kit - 套件 id。
   * @param document - 完整的套件文档。
   * @param expectedRevision - 编辑所依据的版本。
   * @throws RemoteError `scenario-kit/invalid`、`scenario-kit/read-only` 或 `scenario-kit/conflict`。
   */
  async save(kit: string, document: ScenarioKit, expectedRevision: number | undefined): Promise<void> {
    await this.write(kit, [{ op: 'set', path: ['kits', kit], value: this.parse(kit, document) }], expectedRevision)
  }

  /**
   * 保存已经校验过的一批套件。
   * @param kits - 套件，以 id 为键；为空时不写入。
   * @throws RemoteError `scenario-kit/read-only` 或 `scenario-kit/conflict`。
   */
  async saveAll(kits: ReadonlyMap<string, ScenarioKit>): Promise<void> {
    const [first] = kits.keys()
    if (first === undefined) return
    await this.write(first, [...kits].map(([kit, value]) => ({ op: 'set', path: ['kits', kit], value })))
  }

  /**
   * 删除一个用户套件，以及引用它的各工作区在本机的默认套件。
   * @param kit - 套件 id。
   * @throws RemoteError `scenario-kit/not-found`、`scenario-kit/read-only`、`scenario-kit/in-use` 或 `scenario-kit/conflict`。
   */
  async delete(kit: string): Promise<void> {
    this.require(kit)
    if (this.deploymentIds().has(kit)) throw readOnly(kit, `scenario kit "${kit}" comes from this deployment's composition`)
    const children = Object.entries(this.all).flatMap(([id, document]) => parentsOf(document).includes(kit) ? [id] : [])
    if (children.length > 0) {
      throw new RemoteError('scenario-kit/in-use', `scenario kit "${kit}" is referenced by ${children.join(', ')}`, { kit, children })
    }
    const defaults = Object.entries(this.projectDefaults).flatMap(([id, value]) => value === kit ? [id] : [])
    await this.write(kit, [{ op: 'unset', path: ['kits', kit] }, ...defaults.map(unsetDefault)])
  }

  /**
   * 设置或清除一个工作区在本机的默认套件。
   * @param workspaceId - 工作区 id。
   * @param kit - 已保存的套件 id；`null` 清除。
   * @throws RemoteError `scenario-kit/read-only` 或 `scenario-kit/conflict`。
   */
  async setProjectDefault(workspaceId: string, kit: string | null): Promise<void> {
    await this.write(kit ?? workspaceId, [
      kit === null ? unsetDefault(workspaceId) : { op: 'set', path: ['projectDefaults', workspaceId], value: kit },
    ])
  }

  /**
   * 读取 {@link clearProjectDefaults} 之后仍然存在的、由部署提供的本机默认套件；用户的改动恢复为部署的值。
   * @returns 套件 id，以工作区 id 为键。
   */
  suppliedDefaults(): Readonly<Record<string, string>> {
    const inherited = this.base().projectDefaults ?? {}
    return Object.fromEntries(Object.keys(this.projectDefaults).flatMap((id) => {
      const kit = inherited[id]
      return kit === undefined ? [] : [[id, kit]]
    }))
  }

  /**
   * 清除用户为各工作区设置的、在本机的默认套件；部署提供的保持不变，没有可清除的时不写入。
   * @throws RemoteError `scenario-kit/read-only` 或 `scenario-kit/conflict`。
   */
  async clearProjectDefaults(): Promise<void> {
    const supplied = this.suppliedDefaults()
    const workspaces = Object.entries(this.projectDefaults).flatMap(([id, kit]) => supplied[id] === kit ? [] : [id])
    const [first] = workspaces
    if (first !== undefined) await this.write(first, workspaces.map(unsetDefault))
  }

  /**
   * 说明已保存的套件或本机的默认套件为什么不可用。
   * @returns 原因；全部可用时为 undefined。
   */
  violation(): string | undefined {
    const violation = kitsViolation(this.all, this.limits)
    if (violation !== undefined) return `kit "${violation.kit}": ${violation.reason}`
    const dangling = Object.entries(this.projectDefaults).find(([, kit]) => !this.has(kit))
    return dangling === undefined ? undefined : `the default kit "${dangling[1]}" of Workspace "${dangling[0]}" is not stored`
  }

  /** 配置的当前版本；没有设置服务时为 0。 */
  get revision(): number {
    return this.descriptor()?.revision ?? 0
  }

  /**
   * Ids the bundles supply, read from the inherited layer because a write pins the whole map into the profile.
   * @returns the ids.
   */
  deploymentIds(): ReadonlySet<string> {
    return new Set(Object.keys(this.base().kits ?? {}))
  }

  /** 部署提供的一层设置。 */
  private base(): { kits?: Record<string, unknown>; projectDefaults?: Record<string, string> } {
    return this.descriptor()?.base ?? {}
  }

  private parse(kit: string, document: ScenarioKit): ScenarioKit {
    let parsed: ScenarioKit
    try {
      parsed = ScenarioKitSchema(document)
    } catch (error) {
      throw invalid(kit, errorText(error))
    }
    const violation = kitsViolation({ ...this.all, [kit]: parsed }, this.limits)
    if (violation !== undefined) throw invalid(violation.kit === '' ? kit : violation.kit, violation.reason)
    return parsed
  }

  private descriptor(): SettingsDescriptor | undefined {
    return this.ctx.get('settings')?.describe().find(entry => entry.ns === this.entryId)
  }

  /** Persist one edit, classifying a stale-revision refusal and an outranking layer. */
  private async write(kit: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void> {
    const settings = this.ctx.get('settings')
    if (settings === undefined) throw readOnly(kit, 'this deployment composes no settings service, so scenario kits cannot be edited here')
    try {
      // 设置服务在写入队列内核对版本，避免并发删除使已校验的引用失效。
      await settings.mutate(this.entryId, ops, expectedRevision ?? this.revision)
    } catch (error) {
      if (error instanceof SettingsConflictError) {
        throw new RemoteError('scenario-kit/conflict', `scenario kit "${kit}" changed since it was read`,
          { kit, revision: this.revision }, { cause: error })
      }
      // The editor refuses with a plain Error when a later layer sets this entry; the message is the only signal.
      if (error instanceof Error && OVERRIDDEN.test(error.message)) {
        throw readOnly(kit, 'scenario kits are set in the home patch ($DSH_HOME/cordis.patch.yml) or a --patch overlay; edit them there', error)
      }
      throw error
    }
  }
}

function unsetDefault(workspaceId: string): SettingsPathOp {
  return { op: 'unset', path: ['projectDefaults', workspaceId] }
}

function expanded(kits: Readonly<Record<string, ScenarioKit>>, kit: string): ScenarioKitExpansion {
  const expansion = expandKit(kits, kit)
  if (expansion === undefined) throw invalid(kit, 'its references or list modes cannot be resolved')
  return expansion
}
