/** 与 scenario-kits 的连接。没有组合 scenario-kits 时，不存在任何套件。 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { CapabilityItemView, CapabilitySessionLayer } from '@deepseek-ai/dsh-capability-library'
import type {
  DrivenKits, ScenarioKit, ScenarioKitExpansion, ScenarioKitPreview, ScenarioKitRecord, ScenarioKitReferent,
} from '@deepseek-ai/dsh-scenario-kits'
import type { Session } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { ChosenKit, SessionDefaultsSettings } from './types.ts'

/** 套件不能使用的原因。 */
export interface KitProblem {
  /** 不存在的名称；检查本身失败时为空。 */
  readonly missing: readonly ScenarioKitReferent[]
  readonly detail: string
}

/** 代替或补充已保存套件的草稿。 */
export interface KitDraft {
  readonly id: string
  readonly document: ScenarioKit
}

/** 检查套件时代替已保存内容的部分。 */
export interface InspectionDrafts {
  /** 尚未保存的提示词预设，视为已经保存。 */
  readonly promptPreset?: string | undefined
  /** 预览得到的技能和 MCP 服务器；省略时读取能力库。 */
  readonly capabilities?: readonly CapabilityItemView[] | undefined
}

const NO_KIT: ScenarioKitRecord = { kit: null, expansion: null, chosen: false }

/** 读取套件，以及记录会话的默认套件。 */
export class KitLink {
  private driven: DrivenKits | undefined

  /** @param report - 写一条警告；同样的内容只写一次。 */
  constructor(private readonly report: (message: string) => void) {}

  /**
   * 开始使用 scenario-kits 提供的操作。
   * @param driven - 接手默认套件之后得到的操作。
   * @returns 交还默认套件的函数。
   */
  connect(driven: DrivenKits): () => void {
    this.driven = driven
    return () => {
      this.driven = undefined
      driven.dispose()
    }
  }

  /**
   * 展开全部已保存的套件。
   * @param draft - 代替或补充已保存套件的草稿。
   * @returns 展开结果，以套件 id 为键。
   * @throws RemoteError `scenario-kit/invalid`，草稿不可用时。
   */
  expansions(draft?: KitDraft): Readonly<Record<string, ScenarioKitExpansion>> {
    return this.driven?.expansions(draft === undefined ? undefined : { kit: draft.id, document: draft.document }) ?? {}
  }

  /**
   * 把 scenario-kits 仍然保存着的各工作区的本机默认套件，当作没有填写套件的工作区层的套件。
   * @param settings - 本包保存的全部层。
   * @returns 合并后的设置。
   */
  withPrivateDefaults(settings: SessionDefaultsSettings): SessionDefaultsSettings {
    return adopt(settings, this.driven?.privateDefaults())
  }

  /**
   * 得出一份草稿保存之后生效的设置：保存会清除用户的本机默认套件，只留下部署提供的。
   * @param settings - 尚未保存的全部层。
   * @returns 合并后的设置。
   */
  asSaved(settings: SessionDefaultsSettings): SessionDefaultsSettings {
    return adopt(settings, this.driven?.suppliedDefaults())
  }

  /**
   * 本包保存过 {@link withPrivateDefaults} 的结果之后，清除 scenario-kits 中的本机默认套件。
   * 失败时只写日志：它们会在下一次保存时再次清除。
   */
  async releasePrivateDefaults(): Promise<void> {
    try {
      await this.driven?.clearPrivateDefaults()
    } catch (error) {
      this.report(`the project default kits stored by scenario-kits could not be cleared: ${errorMessage(error)}`)
    }
  }

  /**
   * 读取项目文件指定的默认套件。文件不能使用时写一条警告，并视为没有指定。
   * @param workspaceId - 工作区。
   * @returns 套件 id。
   */
  async sharedDefault(workspaceId: WorkspaceId): Promise<string | undefined> {
    try {
      return await this.driven?.sharedDefault(workspaceId)
    } catch (error) {
      this.report(`the shared default kit of Workspace "${workspaceId}" could not be read: ${errorMessage(error)}`)
      return undefined
    }
  }

  /**
   * 检查一个套件能否在某个工作区使用。
   * @param expansion - 套件的展开结果。
   * @param workspaceId - 会话所在的工作区。
   * @param draftPromptPreset - 尚未保存的提示词预设，视为已经保存。
   * @returns 不能使用的原因；可以使用时为 undefined。
   */
  async problemOf(
    expansion: ScenarioKitExpansion, workspaceId: WorkspaceId | undefined, draftPromptPreset?: string,
  ): Promise<KitProblem | undefined> {
    try {
      const missing = withoutDraft(await this.driven?.blocking(expansion, workspaceId) ?? [], draftPromptPreset)
      if (missing.length === 0) return undefined
      return { missing, detail: `this deployment does not supply ${missing.map(({ kind, name }) => `${kind} "${name}"`).join(', ')}` }
    } catch (error) {
      return { missing: [], detail: errorMessage(error) }
    }
  }

  /**
   * 列出一个套件中缺失、关闭、没有获得信任和不可用的项目。
   * @param expansion - 套件的展开结果。
   * @param workspaceId - 会话所在的工作区。
   * @param drafts - 代替已保存内容的部分。
   * @returns 套件的内容和检查结果。
   */
  async inspect(
    expansion: ScenarioKitExpansion, workspaceId: WorkspaceId | undefined, drafts: InspectionDrafts = {},
  ): Promise<ScenarioKitPreview> {
    const { promptPreset, capabilities } = drafts
    const resources = capabilities?.filter(({ present }) => present)
    const inspected = await this.driven?.inspect(expansion, workspaceId, resources) ?? { expansion, missing: [] }
    return { ...inspected, missing: withoutDraft(inspected.missing, promptPreset) }
  }

  /**
   * 把一个套件换算成能力库的会话层。
   * @param expansion - 套件的展开结果。
   * @returns 套件的技能和 MCP 服务器列表。
   */
  capabilityLayer(expansion: ScenarioKitExpansion): CapabilitySessionLayer {
    return this.driven?.capabilityLayer(expansion) ?? {}
  }

  /**
   * 读取会话记录的套件。
   * @param session - 会话。
   * @returns 记录；没有记录时是不使用套件、也不是用户选择的记录。
   */
  recordOf(session: Session): ScenarioKitRecord {
    return this.driven?.recordOf(session) ?? NO_KIT
  }

  /**
   * 记录各层为一个空白会话选出的套件；用户自己选过套件时不写入。
   * @param agent - 会话的 Agent。
   * @param kit - 选出的套件；没有时为 undefined。
   * @returns 是否写入了记录，写入时技能和 MCP 服务器已重新计算。
   */
  async recordDefault(agent: Agent, kit: ChosenKit | undefined): Promise<boolean> {
    return await this.driven?.recordDefault(agent, kit?.id ?? null, { withoutPermission: kit?.fromSharedFile === true }) ?? false
  }
}

/** 把各工作区的默认套件填入没有选择套件的工作区层。 */
function adopt(settings: SessionDefaultsSettings, defaults: Readonly<Record<string, string>> = {}): SessionDefaultsSettings {
  const { workspaces } = settings
  const adopted = Object.entries(defaults)
    .flatMap(([id, kit]) => workspaces[id]?.kit === undefined ? [[id, { ...workspaces[id], kit }] as const] : [])
  return adopted.length === 0 ? settings : { ...settings, workspaces: { ...workspaces, ...Object.fromEntries(adopted) } }
}

function withoutDraft(missing: readonly ScenarioKitReferent[], draftPromptPreset: string | undefined): readonly ScenarioKitReferent[] {
  return missing.filter(({ kind, name }) => kind !== 'prompt-template' || name !== draftPromptPreset)
}
