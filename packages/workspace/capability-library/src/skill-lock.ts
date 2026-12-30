/**
 * Reads the lock file of the `skills` command line tool, which records where each Skill in `~/.agents/skills` came
 * from. The library never writes the file.
 * @module @deepseek-ai/dsh-capability-library/src/skill-lock
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

const lockFile = z.object({
  skills: z.record(z.string(), z.object({
    source: z.string().optional(),
    sourceType: z.string().optional(),
    sourceUrl: z.string().optional(),
    sourceBaseUrl: z.string().optional(),
    ref: z.string().optional(),
    skillPath: z.string().optional(),
    installedAt: z.string().optional(),
  })),
})

/** Where the tool installed one Skill from. */
export interface LockedSkill {
  /** `git` for a repository; `site` for a kit a website serves from its `/.well-known/` folder. */
  readonly kind: 'git' | 'site'
  readonly url: string
  readonly ref?: string
  /** Slash-separated folder of the Skill in the repository. */
  readonly path?: string
  /** Unix milliseconds of the installation. */
  readonly installedAt?: number
}

/**
 * Read the tool's lock files. A file under `$XDG_STATE_HOME` wins over the one in the agents home.
 * @param agentsHome - the shared agents home, such as `~/.agents`.
 * @param stateHome - `$XDG_STATE_HOME`, when set.
 * @returns origins by Skill name; empty without a readable lock file.
 */
export async function readSkillLock(agentsHome: string, stateHome: string | undefined): Promise<ReadonlyMap<string, LockedSkill>> {
  const locked = new Map<string, LockedSkill>()
  const files = [join(agentsHome, '.skill-lock.json'), ...stateHome === undefined || stateHome === '' ? [] : [join(stateHome, 'skills', '.skill-lock.json')]]
  for (const file of files) {
    let parsed: z.infer<typeof lockFile>
    try {
      parsed = lockFile.parse(JSON.parse(await readFile(file, 'utf8')))
    } catch (_absentOrForeign) {
      // The file belongs to another tool: without one this library understands, the Skills keep their local origin.
      continue
    }
    for (const [name, entry] of Object.entries(parsed.skills)) {
      const origin = originOf(entry)
      if (origin !== undefined) locked.set(name, origin)
    }
  }
  return locked
}

function originOf(entry: z.infer<typeof lockFile>['skills'][string]): LockedSkill | undefined {
  const at = entry.installedAt === undefined ? Number.NaN : Date.parse(entry.installedAt)
  const installed = Number.isFinite(at) ? { installedAt: at } : {}
  const { sourceUrl, source } = entry
  if (entry.sourceType === 'well-known') {
    // One site can serve several kits, which their base URLs tell apart.
    const url = entry.sourceBaseUrl ?? sourceUrl?.split('/.well-known/', 1)[0] ?? source
    return url === undefined ? undefined : { kind: 'site', url, ...installed }
  }
  if (entry.sourceType === 'local' || entry.sourceType === 'node_modules') return undefined
  const shorthand = source !== undefined && /^[\w.-]+\/[\w.-]+$/.test(source) ? `https://github.com/${source}` : undefined
  const url = (entry.sourceType === 'github' ? shorthand : undefined) ?? sourceUrl ?? shorthand
  if (url === undefined) return undefined
  const path = entry.skillPath?.replace(/\/?SKILL\.md$/, '')
  return {
    kind: 'git', url: url.replace(/(\/\/)[^/@\s]+@/, '$1').replace(/^(https:\/\/github\.com\/.+)\.git$/, '$1'), ...installed,
    ...entry.ref === undefined ? {} : { ref: entry.ref }, ...path === undefined ? {} : { path },
  }
}
