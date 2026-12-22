/**
 * Finds Skills that other coding agents on this computer keep in their own user folders.
 * @module @deepseek-ai/dsh-capability-library/src/agent-skills
 */

import { realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { git, GitCommandError, type SkillGitOptions } from './git-command.ts'
import type { AgentSkill } from './skill-installer.ts'
import type { LockedSkill } from './skill-lock.ts'
import { folderSkills } from './skill-repository.ts'
import { skillDirectorySource } from './sources.ts'

/** User Skill folders below the home directory, as each agent documents them. */
const SKILL_FOLDERS: readonly (readonly [agent: string, ...path: string[]])[] = [
  ['Claude Code', '.claude', 'skills'], ['Codex', '.codex', 'skills'], ['Cursor', '.cursor', 'skills'],
  ['Gemini CLI', '.gemini', 'skills'], ['Antigravity', '.gemini', 'config', 'skills'], ['GitHub Copilot', '.copilot', 'skills'],
  ['OpenCode', '.config', 'opencode', 'skills'], ['Amp', '.config', 'agents', 'skills'], ['Windsurf', '.codeium', 'windsurf', 'skills'],
  ['Goose', '.config', 'goose', 'skills'], ['Qwen Code', '.qwen', 'skills'], ['Kimi', '.kimi', 'skills'], ['Kiro', '.kiro', 'skills'],
  ['Factory Droid', '.factory', 'skills'], ['Roo Code', '.roo', 'skills'], ['Kilo Code', '.kilocode', 'skills'],
  ['Trae', '.trae', 'skills'], ['Trae CN', '.trae-cn', 'skills'], ['Crush', '.config', 'crush', 'skills'], ['OpenClaw', '.openclaw', 'skills'],
]

/** What the search needs to know about the library's own Skills. */
export interface AgentSkillSearch {
  /** The user's home directory. */
  readonly home: string
  /** Real folders of listed Skills; an agent folder that links to one is not another copy. */
  readonly listed: ReadonlySet<string>
  /** Origins the `skills` command line tool recorded, by Skill name. */
  readonly locked: ReadonlyMap<string, LockedSkill>
  readonly git: SkillGitOptions
}

/**
 * Find the Skills of every known agent folder, each real folder once.
 * @param search - where to look and what the library already lists.
 * @returns the Skills in agent order.
 */
export async function findAgentSkills(search: AgentSkillSearch): Promise<AgentSkill[]> {
  const seen = new Set(search.listed)
  const skills: AgentSkill[] = []
  for (const [agent, ...path] of SKILL_FOLDERS) {
    const root = join(search.home, ...path)
    let found
    try {
      found = await folderSkills(root)
    } catch (_absent) {
      // The agent is not installed or keeps no Skills of its own.
      continue
    }
    for (const skill of found) {
      let directory: string
      try {
        directory = await realpath(join(root, skill.path))
      } catch (_dangling) {
        // A link whose folder is gone holds no Skill.
        continue
      }
      // A folder inside a listed one, such as an agent folder that links to a Skill root, is listed already.
      if (seen.has(directory)) continue
      seen.add(directory)
      const origin = await originOf(directory, skill.name, search)
      skills.push({ agent, directory, found: skill, ...origin === undefined ? {} : { origin } })
    }
  }
  return skills
}

/** The repository a folder is a checkout of, so an installed copy can follow it. */
async function originOf(directory: string, name: string | undefined, search: AgentSkillSearch): Promise<AgentSkill['origin']> {
  const locked = name === undefined ? undefined : search.locked.get(name)
  if (locked?.kind === 'git' && directory.includes(`${sep}.agents${sep}`)) {
    return { url: locked.url, path: locked.path ?? name ?? '', commit: '', ...locked.ref === undefined ? {} : { ref: locked.ref } }
  }
  const source = await skillDirectorySource(directory)
  if (source.kind !== 'git' || source.url === undefined || !/^(?:https?:|ssh:|[\w.-]+@)/.test(source.url)) return undefined
  try {
    const head = await git(source.root, ['rev-parse', 'HEAD'], search.git)
    return head.exitCode === 0 ? { url: source.url, path: relative(source.root, directory).split(sep).join('/'), commit: head.stdout.trim() } : undefined
  } catch (error) {
    // Without git the copy is still usable; it only cannot be updated.
    if (error instanceof GitCommandError) return undefined
    throw error
  }
}
