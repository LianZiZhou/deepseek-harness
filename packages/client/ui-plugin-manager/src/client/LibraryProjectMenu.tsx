/** The menu that chooses the project whose switches, overrides, and project files the Library shows. */
import { useCallback, type ReactNode } from 'react'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { ChoiceMenu, IconFolderCloseRegular, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LibraryFace } from './library-store.ts'
import type { LibraryTranslate } from './LibraryControls.tsx'

/** Props of {@link ProjectMenu}. */
export interface ProjectMenuProps {
  /** Title of the chosen project; undefined for none. */
  readonly project: string | undefined
  readonly workspaces: readonly WorkspaceView[]
  readonly setProject: LibraryFace['setProject']
  readonly t: LibraryTranslate
}

/**
 * Render the project menu.
 * @param props - the chosen project, the projects, the choice callback, and localized copy.
 * @returns the menu, or nothing without a project.
 */
export function ProjectMenu({ project, workspaces, setProject, t }: ProjectMenuProps): ReactNode {
  const choose = useCallback((id: string): void => {
    setProject(workspaces.find(workspace => workspace.workspaceId === id)?.workspaceId ?? null)
  }, [setProject, workspaces])
  if (workspaces.length === 0) return null
  const items: MenuEntry[] = [
    { id: '', label: t('project.none') }, { type: 'separator', id: 'projects' },
    ...workspaces.map(workspace => ({ id: workspace.workspaceId, label: workspace.title })),
  ]
  const selected = workspaces.find(workspace => workspace.title === project)?.workspaceId ?? ''
  return (
    <ChoiceMenu bare label={t('project.label')} value={project ?? t('project.none')} items={items} selected={selected} onSelect={choose}
      icon={<IconFolderCloseRegular size={14} />} />
  )
}

/**
 * Render the `library.project` factory: the menu over the Library's own choice.
 * @param props - the Library's view preferences, its projects, and the choice callback.
 * @returns the menu.
 */
export function LibraryProject({ usePreferences, useWorkspaces, setProject, t }: FactoryComponentPropsOf<'library.project'>): ReactNode {
  const id = usePreferences(prefs => prefs.workspaceId)
  const workspaces = useWorkspaces(state => state.items)
  const project = workspaces.find(workspace => workspace.workspaceId === id)?.title
  return <ProjectMenu project={project} workspaces={workspaces} setProject={setProject} t={t} />
}
