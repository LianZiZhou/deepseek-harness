/** 由另一个插件决定新会话的默认套件时，双方互相提供的操作。 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CapabilityItemView, CapabilitySessionLayer } from '@deepseek-ai/dsh-capability-library'
import type { Session } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type {
  ScenarioKit, ScenarioKitApplyResult, ScenarioKitExpansion, ScenarioKitPreview, ScenarioKitRecord, ScenarioKitReferent,
} from './types.ts'

/** 决定新会话默认套件的插件向本包提供的操作。 */
export interface DefaultKitDriver {
  /**
   * 在驱动方自己的会话队列里运行一次用户选择套件的操作，完成后让会话的其余默认值跟上。
   * @param agent - 会话的 Agent。
   * @param work - 记录并应用套件；驱动方必须恰好调用一次。
   * @returns `work` 的结果。
   */
  change(agent: Agent, work: () => Promise<ScenarioKitApplyResult>): Promise<ScenarioKitApplyResult>
  /**
   * 读取一个工作区在本机的默认套件。
   * @param workspaceId - 工作区。
   * @returns 套件 id；空字符串表示明确不使用套件，没有设置时为 undefined。
   */
  workspaceKit(workspaceId: WorkspaceId): string | undefined
  /**
   * 保存一个工作区在本机的默认套件。
   * @param workspaceId - 工作区。
   * @param kit - 套件 id；`null` 清除。
   * @returns 保存完成时兑现。
   */
  setWorkspaceKit(workspaceId: WorkspaceId, kit: string | null): Promise<void>
  /**
   * 清除驱动方保存的、指向一个已删除套件的默认值。
   * @param kit - 已删除的套件 id。
   * @returns 清除完成时兑现。
   */
  forgetKit(kit: string): Promise<void>
}

/** 交出默认套件期间，本包向驱动方提供的操作。 */
export interface DrivenKits {
  /** 收回控制：本包重新为新会话应用项目的默认套件。 */
  readonly dispose: () => void
  /**
   * 展开全部已保存的套件。
   * @param draft - 代替或补充已保存套件的草稿。
   * @returns 展开结果，以套件 id 为键；不能展开的套件不列出。
   * @throws RemoteError `scenario-kit/invalid`，草稿不可用时。
   */
  expansions(draft?: { readonly kit: string; readonly document: ScenarioKit }): Readonly<Record<string, ScenarioKitExpansion>>
  /**
   * 列出展开结果中缺失、关闭、没有获得信任和不可用的名称。
   * @param expansion - 展开结果。
   * @param workspaceId - 会话所在的工作区。
   * @param resources - 代替能力库当前内容的技能和 MCP 服务器，用于预览尚未保存的开关；省略时读取能力库。
   * @returns 检查结果。
   */
  inspect(
    expansion: ScenarioKitExpansion, workspaceId: WorkspaceId | undefined, resources?: readonly CapabilityItemView[],
  ): Promise<ScenarioKitPreview>
  /**
   * 列出使套件不能应用的缺失名称。
   * @param expansion - 展开结果。
   * @param workspaceId - 会话所在的工作区。
   * @returns 缺失的名称；可以应用时为空。
   */
  blocking(expansion: ScenarioKitExpansion, workspaceId: WorkspaceId | undefined): Promise<readonly ScenarioKitReferent[]>
  /**
   * 读取会话记录的套件。较早的版本已经把套件的模板记录为手动打开的模板，这时展开结果不再列出它们。
   * @param session - 会话。
   * @returns 记录。
   */
  recordOf(session: Session): ScenarioKitRecord
  /**
   * 为空白会话记录默认套件，只影响它的技能和 MCP 服务器列表；其余设置由驱动方写入。
   * 用户已经选过套件、会话已经开始或记录没有变化时不写入。
   * @param agent - 会话的 Agent。
   * @param kit - 套件 id；`null` 表示没有默认套件。
   * @param options - `withoutPermission` 从记录中去掉权限，用于只由项目文件选中的套件。
   * @returns 是否写入了记录，写入之后技能和 MCP 服务器已按当前各层重新计算。
   */
  recordDefault(agent: Agent, kit: string | null, options: { readonly withoutPermission: boolean }): Promise<boolean>
  /**
   * 读取项目文件中的默认套件。
   * @param workspaceId - 工作区。
   * @returns 套件 id；没有文件或工作区没有登记时为 undefined。
   * @throws RemoteError `scenario-kit/invalid-shared-default`。
   */
  sharedDefault(workspaceId: WorkspaceId): Promise<string | undefined>
  /**
   * 读取尚未移入驱动方的、本包保存的各工作区在本机的默认套件。
   * @returns 套件 id，以工作区 id 为键。
   */
  privateDefaults(): Readonly<Record<string, string>>
  /**
   * 读取 {@link clearPrivateDefaults} 之后仍然存在的、由部署提供的本机默认套件。
   * @returns 套件 id，以工作区 id 为键。
   */
  suppliedDefaults(): Readonly<Record<string, string>>
  /**
   * 驱动方保存 {@link privateDefaults} 之后，从本包的设置中清除它们。
   * @returns 清除完成时兑现。
   */
  clearPrivateDefaults(): Promise<void>
  /**
   * 把展开结果换算成能力库的会话层。
   * @param expansion - 展开结果。
   * @returns 技能和 MCP 服务器列表。
   */
  capabilityLayer(expansion: ScenarioKitExpansion): CapabilitySessionLayer
}
