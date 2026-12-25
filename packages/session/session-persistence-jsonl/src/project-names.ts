/** Remembered entry names of project directories, which let a Session lookup skip projects that cannot hold the Session. */

import { readdir, stat } from 'node:fs/promises'
import { encodeSegment, logSuffix } from './format.ts'
import type { SessionId } from '@deepseek-ai/dsh-session'

/**
 * Protocol constant, not deployment configuration: the coarsest directory timestamp of a supported filesystem (FAT, 2 s).
 * Names read sooner after a change could miss a second change that leaves the same timestamp.
 */
const TIMESTAMP_GRANULARITY_MS = 2_000

/** Names read from one project directory, valid while the directory keeps `revision`. */
interface ProjectNames {
  readonly revision: string
  readonly names: ReadonlySet<string>
}

/** Fold case, because a case-insensitive filesystem also finds a name in another case. */
const fold = (name: string): string => name.toLowerCase()

/**
 * Names of the entries in each project directory, read again when the directory's metadata changes.
 * A filesystem that does not update directory timestamps can hide a new entry, so a caller that
 * finds nothing must look in every project before it reports a Session as absent.
 */
export class ProjectNameCache {
  private readonly projects = new Map<string, ProjectNames>()

  /**
   * Select the projects that have an entry for a Session, in their given order.
   * @param projects - every project directory of the root; others are forgotten.
   * @param id - Session identity to look for.
   * @returns projects with a Session directory or an obsolete flat log for `id`, and projects that could not be read.
   */
  async candidates(projects: readonly string[], id: SessionId): Promise<string[]> {
    const segment = encodeSegment(id)
    const wanted = [segment, segment + logSuffix('zstd'), segment + logSuffix('none')].map(fold)
    const names = await Promise.all(projects.map(project => this.read(project)))
    if (this.projects.size > projects.length) {
      const present = new Set(projects)
      for (const project of this.projects.keys()) if (!present.has(project)) this.projects.delete(project)
    }
    return projects.filter((_project, index) => {
      const known = names[index]
      return known === undefined || wanted.some(name => known.has(name))
    })
  }

  /** Read one project's names; an unreadable project has none, and the caller's own access reports why. */
  private async read(project: string): Promise<ReadonlySet<string> | undefined> {
    try {
      const startedAt = Date.now()
      const { dev, ino, mtimeNs, ctimeNs, mtimeMs, ctimeMs } = await stat(project, { bigint: true })
      const revision = [dev, ino, mtimeNs, ctimeNs].join(':')
      const known = this.projects.get(project)
      if (known?.revision === revision) return known.names
      const names = new Set((await readdir(project)).map(fold))
      const changedAt = Math.max(Number(mtimeMs), Number(ctimeMs))
      if (startedAt - changedAt > TIMESTAMP_GRANULARITY_MS) this.projects.set(project, { revision, names })
      else this.projects.delete(project)
      return names
    } catch (_unreadable) {
      // Any failure selects the project, whose lookup then meets and classifies the same failure.
      return undefined
    }
  }
}
