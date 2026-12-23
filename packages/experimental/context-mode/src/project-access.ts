/** 根据真实目录确定一次上下文操作的目标，在读取数据前复核跨项目授权。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** 共享的是当次读取权限，索引仍属于目标目录。 */
export interface ProjectAccess {
  readonly directory: string
  readonly root: string
  readonly dev: number
  readonly ino: number
  readonly excludedRoots: readonly string[]
  /** 检索其他工作区的结果时，调用方需要明确选回该索引。 */
  readonly workspaceId?: WorkspaceId
  readonly file?: string
}

function inside(root: string, path: string): boolean {
  const suffix = relative(root, path)
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`)
}

function rejectTarget(): never {
  throw new HarnessError('Use a current local workspace and a path inside it. Retry if the directory changed.', 'CONTEXT_MODE_PROJECT_INVALID')
}

/** 工作区在本功能中的身份：环境的主目录和已登记的会话。 */
interface Project {
  readonly id: WorkspaceId
  readonly path: string
  readonly sessionIds: readonly SessionId[]
}

/**
 * 读取当前登记的工作区，目录取环境的主目录。
 * @param ctx 当前插件上下文。
 * @returns 按登记顺序排列的工作区；没有登记服务时为空。
 */
export function projectsOf(ctx: Context): readonly Project[] {
  const registry = ctx.get('workspaceRegistry')
  return registry?.list().map(({ id, sessionIds, defaultEnvironmentId }) => ({
    id, sessionIds, path: registry.environments.mainDirectory(defaultEnvironmentId),
  })) ?? []
}

function containing(workspaces: readonly Project[], path: string): Project | undefined {
  let found: Project | undefined
  for (const item of workspaces) {
    if (inside(item.path, path) && (!found || item.path.length > found.path.length)) found = item
  }
  return found
}

async function locate(ctx: Context, agent: Agent, name: string, input: Record<string, unknown>) {
  const { session } = agent
  if (ctx.workingDirectory.host(session)) rejectTarget()
  const cwd = ctx.workingDirectory.get(session)
  const workspaces = projectsOf(ctx)
  const source = workspaces.find(workspace => workspace.sessionIds.includes(session.id))
  const home = source?.path ?? await realpath(session.header.cwd ?? cwd)
  const requested = input.workspace
  const explicit = workspaces.find(item => item.id === requested || item.path === requested)
  if (requested !== undefined && (!explicit || name === 'ctx_purge')) rejectTarget()
  const base = explicit?.path ?? cwd
  const path = name === 'ctx_index' ? input.path : undefined
  const argument = name === 'ctx_execute' ? input.file : path
  if (argument !== undefined && (typeof argument !== 'string' || !argument.trim())) rejectTarget()
  const file = argument === undefined ? undefined : await realpath(resolve(base, argument))
  const actual = file ?? await realpath(base)
  const owner = containing(workspaces, actual)
  if (explicit && owner !== explicit) rejectTarget()
  const local = inside(home, actual) && (!owner || owner === source || inside(owner.path, home))
  const root = local ? home : owner?.path
  if (!root || dirname(root) === root || await realpath(root) !== root) rejectTarget()
  const location = await stat(root)
  if (!location.isDirectory()) rejectTarget()
  const directory = explicit || !local ? root : cwd
  if (!inside(root, await realpath(directory))) rejectTarget()
  return { source, owner, home, local, directory, root, file, dev: location.dev, ino: location.ino }
}

/**
 * 每次按工作区实际归属和当前组成员授权，不将协作开关当成索引权限。
 * @param ctx 当前插件上下文。
 * @param exec 已经工具策略处理的调用。
 * @param agent 已确认有本地工作目录的调用者。
 * @param input 当前工具的最终参数。
 * @param storageDir 不能作为普通项目内容读取的内部存储。
 * @returns 仅用于当前调用的目录和文件。
 */
export async function projectAccess(
  ctx: Context, exec: ToolRunContext, agent: Agent, input: Record<string, unknown>, storageDir: string,
): Promise<ProjectAccess> {
  const before = await locate(ctx, agent, exec.name, input)
  if (!before.local) {
    if (exec.name === 'ctx_purge') rejectTarget()
    const groups = ctx.get('workspaceGroups')
    const membership = await groups?.forSession(agent.session.id)
    const same = membership?.source.kind === 'workspace' && membership.source.id === before.source?.id
      && membership.workspaces.some(item => item.id === before.owner?.id && item.path === before.root)
    if (!same) {
      const reason = `${exec.name}: access the other workspace at ${before.root} for this call.`
      const decision = await ctx.get('approval')?.request({
        agent, toolName: exec.name, callId: exec.rootCallId, signal: exec.signal, reason,
        displayReason: { en: reason, zh: `${exec.name} 需要访问其他工作区 ${before.root}，仅本次有效。` },
      })
      exec.signal.throwIfAborted()
      if (decision !== 'allowed-once') throw new HarnessError('Cross-workspace access was not approved.', 'CONTEXT_MODE_ACCESS_DENIED')
    }
    const after = await locate(ctx, agent, exec.name, input)
    if (after.root !== before.root || after.file !== before.file || after.directory !== before.directory
      || after.source?.id !== before.source?.id || after.owner?.id !== before.owner?.id || after.home !== before.home
      || after.dev !== before.dev || after.ino !== before.ino) rejectTarget()
    if (same) {
      const current = await groups?.forSession(agent.session.id)
      if (ctx.get('workspaceGroups') !== groups || current?.groupId !== membership.groupId
        || current.source.kind !== 'workspace' || current.source.id !== membership.source.id
        || !current.workspaces.some(item => item.id === before.owner?.id && item.path === before.root)) rejectTarget()
    }
  }
  const { root, directory, file } = before
  const excludedRoots = projectsOf(ctx).map(item => item.path)
    .filter(path => path !== root && inside(root, path))
  const store = await realpath(storageDir)
  if (inside(store, root) || (file && inside(store, file))) rejectTarget()
  if (inside(root, store)) excludedRoots.push(store)
  exec.signal.throwIfAborted()
  return {
    root, directory, dev: before.dev, ino: before.ino, excludedRoots,
    ...file === undefined ? {} : { file },
    ...before.owner && directory !== ctx.workingDirectory.get(agent.session) ? { workspaceId: before.owner.id } : {},
  }
}
