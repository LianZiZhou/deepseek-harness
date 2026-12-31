/** 查出一个会话所在的工作区和分组。 */
import { isAbsolute, relative, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { realpathNormalize, type Workspace } from '@deepseek-ai/dsh-workspace'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { DefaultsContext } from './types.ts'

/**
 * 查出会话所在的工作区和它的分组。刚创建的会话还没有登记到工作区，按目录查找。
 * @param ctx - 服务自己的上下文。
 * @param cwd - 会话的目录。
 * @param sessionId - 已经存在的会话。
 * @returns 会话的位置；不属于任何工作区时为空对象。
 */
export async function placeOf(ctx: Context, cwd: string | undefined, sessionId?: SessionId): Promise<DefaultsContext> {
  const registered = sessionId === undefined ? undefined : ctx.workspaceRegistry.resolveBySession(sessionId)
  const workspace = registered ?? await workspaceAt(ctx, cwd)
  return workspace === undefined ? {} : placeIn(ctx, workspace.id)
}

/**
 * 查出一个工作区所属的分组。
 * @param ctx - 服务自己的上下文。
 * @param workspaceId - 工作区。
 * @returns 该工作区里的会话的位置。
 */
export function placeIn(ctx: Context, workspaceId: WorkspaceId): DefaultsContext {
  const group = ctx.get('workspaceGroups')?.list().find(({ workspaceIds }) => workspaceIds.includes(workspaceId))
  return { workspaceId, ...group === undefined ? {} : { groupId: group.id } }
}

/** 主目录包含该目录的工作区；有多个时取最深的一个。 */
async function workspaceAt({ workspaceRegistry }: Context, cwd: string | undefined): Promise<Workspace | undefined> {
  if (cwd === undefined) return undefined
  // 目录可能还没有创建，这时按请求中的写法比较。
  const directory = await realpathNormalize(cwd).catch(() => cwd)
  return workspaceRegistry.list()
    .map(workspace => ({ workspace, path: workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId) }))
    .filter(({ path }) => contains(path, directory))
    .sort((left, right) => right.path.length - left.path.length)[0]?.workspace
}

function contains(root: string, path: string): boolean {
  const between = relative(root, path)
  return !isAbsolute(between) && between.split(sep)[0] !== '..'
}
