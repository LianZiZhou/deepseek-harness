/**
 * Decides whether the debugger is active in the main Session of a subagent tree.
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import type { SubagentDebuggerSettings } from './settings.ts'

/** Preferences that choose the covered Sessions. */
export type SubagentDebuggerScopeSettings = Pick<SubagentDebuggerSettings,
  'scope' | 'scopeGroupIds' | 'scopeWorkspaceIds' | 'scopeOutsideWorkspaces' | 'newSessionsSince'>

/**
 * Whether the conversation in `session` started at or after `since`. The first turn counts rather than the
 * creation time, because a new conversation can reuse a blank Session created earlier. A fork starts with its
 * first own turn; a rewind child continues its source, so its inherited turns count.
 */
async function startedSince(session: Session, since: number): Promise<boolean> {
  const events = await session.readEvents(session.header.origin === 'rewind' ? undefined : session.inheritedEventCount)
  const first = events.find(event => event.type === 'turn/start')
  return (first?.time ?? session.header.createdAt) >= since
}

/** Whether the `selected` scope covers `session` through its Workspace, its group, or its lack of a Workspace. */
async function inSelectedScope(ctx: Context, settings: SubagentDebuggerScopeSettings, session: Session): Promise<boolean> {
  const workspace = ctx.get('workspaceRegistry')?.list().find(entry => entry.sessionIds.includes(session.id))
  if (workspace === undefined ? settings.scopeOutsideWorkspaces : settings.scopeWorkspaceIds.includes(workspace.id)) return true
  if (settings.scopeGroupIds.length === 0) return false
  const group = await ctx.get('workspaceGroups')?.forSession(session.id)
  return group !== undefined && settings.scopeGroupIds.includes(group.groupId)
}

/**
 * Whether the preferences cover a Session. Membership and the Session's start are read on every call, so a
 * moved Session follows its current Workspace and group.
 * @param ctx - plugin context; a deployment without Workspaces counts every Session as outside them.
 * @param settings - current scope preferences.
 * @param session - main Session of the subagent tree.
 * @returns whether the debugger holds and shows messages of this tree.
 */
export async function coversSession(ctx: Context, settings: SubagentDebuggerScopeSettings, session: Session): Promise<boolean> {
  if (settings.scope === 'selected' && !await inSelectedScope(ctx, settings, session)) return false
  return settings.newSessionsSince === 0 || startedSince(session, settings.newSessionsSince)
}
