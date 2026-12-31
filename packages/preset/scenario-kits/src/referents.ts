/** 检查套件展开结果引用的名称在当前环境里是否存在、开启和获得信任。 */
import type { Context } from '@deepseek-ai/cordis'
import type { CapabilityItemView, ProjectMcpServerView } from '@deepseek-ai/dsh-capability-library'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { errorText } from './errors.ts'
import { workspaceDirectory } from './project-default.ts'
import type { ScenarioKit, ScenarioKitExpansion, ScenarioKitModel, ScenarioKitPreview, ScenarioKitReferent } from './types.ts'

/** 只在直接的来源缺少某个名称时才读取的较慢的来源。 */
interface ProjectSources {
  /** 能力库列出的技能和 MCP 服务器。 */
  readonly items: () => Promise<readonly CapabilityItemView[]>
  /** 项目文件定义的 MCP 服务器。 */
  readonly servers: () => Promise<readonly ProjectMcpServerView[]>
}

/** 按需读取各个提供方。没有组合的服务不提供任何名称。 */
export class KitReferents {
  /**
   * @param ctx - 套件服务自己的上下文。
   * @param catalogWaitMs - 等待供应商模型目录的上限，单位毫秒。
   */
  constructor(private readonly ctx: Context, private readonly catalogWaitMs: number) {}

  /**
   * 列出展开结果中缺失、关闭、没有获得信任和不可用的名称。
   * @param expansion - 套件的展开结果。
   * @param workspaceId - 项目中的技能和 MCP 服务器也算作存在的工作区。
   * @param resources - 同一次操作已经读过的能力库内容。
   * @returns 展开结果和检查结果。
   */
  async inspect(
    expansion: ScenarioKitExpansion, workspaceId: WorkspaceId | undefined, resources?: readonly CapabilityItemView[],
  ): Promise<ScenarioKitPreview> {
    const items = resources ?? await this.libraryItems([expansion], workspaceId)
    const servers = await this.projectServers(expansion, workspaceId)
    const missing = await this.missing(expansion, workspaceId, {
      items: () => Promise.resolve(items),
      servers: () => Promise.resolve(servers),
    })
    const untrusted = servers
      .filter(server => server.trust !== 'trusted' && expansion.mcp?.items.includes(server.name) === true)
      .map(server => server.name)
    const disabled = items.filter((item) => {
      const list = item.kind === 'skill' ? expansion.skills : expansion.mcp
      return list?.items.includes(item.name) && (!item.effective || (item.globalSwitch === 'mcp-manager' && !item.globalEnabled))
    }).map(({ kind, name }) => ({ kind, name }))
    const { model } = expansion
    const offered = model === undefined || await this.offersModel(model) !== false
    return {
      expansion,
      missing,
      ...offered ? {} : { unavailable: [{ kind: 'model', name: `${model.provider}/${model.model}` }] },
      ...untrusted.length === 0 ? {} : { untrusted },
      ...disabled.length === 0 ? {} : { disabled },
    }
  }

  /**
   * 列出使套件不能应用的缺失名称。能力库和项目文件只在其他来源缺少某个名称时读取。
   * @param expansion - 套件的展开结果。
   * @param workspaceId - 项目中的技能和 MCP 服务器也算作存在的工作区。
   * @returns 缺失的名称；套件可以应用时为空。
   */
  blocking(expansion: ScenarioKitExpansion, workspaceId: WorkspaceId | undefined): Promise<readonly ScenarioKitReferent[]> {
    return this.missing(expansion, workspaceId, {
      items: () => this.libraryItems([expansion], workspaceId),
      servers: () => this.projectServers(expansion, workspaceId),
    })
  }

  /**
   * 读取套件的列表用到的能力库内容。一次列表、导入或审计操作共用一份；已关闭和不存在是两种不同的状态。
   * @param kits - 套件或展开结果；都没有技能和 MCP 列表时不读取。
   * @param workspaceId - 所在的工作区。
   * @returns 存在的技能和 MCP 服务器；读取失败时为空，并写一条警告。
   */
  async libraryItems(
    kits: readonly (ScenarioKit | ScenarioKitExpansion)[], workspaceId: WorkspaceId | undefined,
  ): Promise<readonly CapabilityItemView[]> {
    const library = this.ctx.get('capabilityLibrary')
    if (library === undefined || !kits.some(kit => kit.skills !== undefined || kit.mcp !== undefined)) return []
    try {
      const { items } = await library.list(workspaceId === undefined ? {} : { workspaceId })
      return items.filter(item => item.present)
    } catch (error) {
      this.ctx.logger.warn(`scenario-kits: could not read capability switches: ${errorText(error)}`)
      return []
    }
  }

  /**
   * 找出一个会话模式 id 实际选中的预设；没有声明 `cordis` 时，registry 按 `standard` 运行它。
   * @param id - 套件里的会话模式 id。
   * @returns 预设 id；没有声明时为 undefined。
   */
  async suppliedPreset(id: string): Promise<string | undefined> {
    const declared = new Set((await this.ctx.get('agentPresets')?.list() ?? []).map(preset => preset.id))
    if (declared.has(id)) return id
    return id === 'cordis' && declared.has('standard') ? 'standard' : undefined
  }

  /**
   * 查询供应商的目录里是否有某个模型。
   * @param route - 供应商和模型。
   * @returns 目录没有及时回答、读取失败或没有模型服务时为 undefined。
   */
  async offersModel({ provider, model }: ScenarioKitModel): Promise<boolean | undefined> {
    return this.answer(this.ctx.get('llm')?.isModelInCatalog(provider, model))
  }

  /**
   * 查询某个模型是否支持一个推理强度。
   * @param route - 供应商和模型。
   * @param effort - 推理强度 id。
   * @returns 供应商没有及时回答、读取失败或没有模型服务时为 undefined。
   */
  async offersEffort({ provider, model }: ScenarioKitModel, effort: string): Promise<boolean | undefined> {
    const info = await this.answer(this.ctx.get('llm')?.resolveModelInfo(provider, model))
    return info === undefined ? undefined : info.reasoning?.efforts.some(({ id }) => id === effort) === true
  }

  private async missing(
    expansion: ScenarioKitExpansion, workspaceId: WorkspaceId | undefined, sources: ProjectSources,
  ): Promise<readonly ScenarioKitReferent[]> {
    const { agentPreset, permission, promptTemplates, skills, mcp } = expansion
    const missing: ScenarioKitReferent[] = []
    if (agentPreset !== undefined && await this.suppliedPreset(agentPreset) === undefined) missing.push({ kind: 'agent-preset', name: agentPreset })
    if (permission !== undefined && this.ctx.get('permissionPresets')?.names.includes(permission) !== true) {
      missing.push({ kind: 'permission', name: permission })
    }
    if (promptTemplates.length > 0) {
      const templates = new Set(this.ctx.get('promptPresets')?.list().presets.map(row => row.promptPreset) ?? [])
      for (const name of promptTemplates) if (!templates.has(name)) missing.push({ kind: 'prompt-template', name })
    }
    if (skills !== undefined) {
      const cwd = workspaceId === undefined ? undefined : workspaceDirectory(this.ctx, workspaceId)
      const listed = await this.ctx.get('skills')?.list(cwd === undefined ? {} : { cwd }) ?? []
      const absent = without(skills.items, listed)
      // 项目文件技能可能只在预设的私有注册表中，管理视图另有按工作区的发现结果。
      const found = absent.length === 0 ? [] : (await sources.items()).filter(item => item.kind === 'skill')
      for (const name of without(absent, found)) missing.push({ kind: 'skill', name })
    }
    if (mcp !== undefined) {
      const absent = without(mcp.items, this.ctx.get('mcpManager')?.list() ?? [])
      const found = absent.length === 0 ? [] : await sources.servers()
      for (const name of without(absent, found)) missing.push({ kind: 'mcp', name })
    }
    return missing
  }

  private async projectServers(
    expansion: ScenarioKitExpansion, workspaceId: WorkspaceId | undefined,
  ): Promise<readonly ProjectMcpServerView[]> {
    const library = this.ctx.get('capabilityLibrary')
    if (expansion.mcp === undefined || workspaceId === undefined || library === undefined) return []
    try {
      return (await library.projectMcp({ workspaceId })).servers
    } catch (error) {
      // An unreadable `.dsh/mcp.json` supplies no server; the library reports the file itself.
      this.ctx.logger.debug(error)
      return []
    }
  }

  /** 等待供应商的回答，超过上限或读取失败时放弃；结论不明时不能说模型不存在。 */
  private async answer<Value>(reading: Promise<Value> | undefined): Promise<Value | undefined> {
    if (reading === undefined) return undefined
    const expired = Promise.withResolvers<undefined>()
    const timer = setTimeout(() => { expired.resolve(undefined) }, this.catalogWaitMs)
    try {
      return await Promise.race([reading, expired.promise])
    } catch (error) {
      this.ctx.logger.debug(error)
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }
}

function without(names: readonly string[], supplied: readonly { readonly name: string }[]): readonly string[] {
  const known = new Set(supplied.map(({ name }) => name))
  return names.filter(name => !known.has(name))
}
