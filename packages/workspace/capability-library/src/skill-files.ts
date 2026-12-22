/**
 * Reads Skill folders: front matter, bounded file listings, and content digests that ignore what running or
 * installing a Skill writes into its folder.
 * @module @deepseek-ai/dsh-capability-library/src/skill-files
 */

import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'

/** File that marks a Skill folder. */
export const SKILL_FILE = 'SKILL.md'

/** Folders that dependency installs and interpreters write beside a Skill's own files. */
const GENERATED_FOLDERS: ReadonlySet<string> = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache',
])
const GENERATED_FILE = /^\.DS_Store$|\.py[co]$/

/** What a `SKILL.md` declares. */
export interface SkillText {
  readonly name: string | undefined
  readonly description: string | undefined
  readonly body: string
}

/** One regular file of a Skill folder; `path` is slash-separated and relative to the folder. */
export interface SkillFile {
  readonly path: string
  readonly size: number
}

/** Most files and bytes one Skill folder may hold. */
export interface SkillFolderLimits {
  readonly maxFiles: number
  readonly maxBytes: number
}

/** A Skill folder that exceeds the configured limits. */
export class SkillFolderLimitError extends /* plain-error: contained in the library, which reports a coded error or a reason. */ Error {}

/**
 * Read the front matter of a `SKILL.md`.
 * @param text - the file's text.
 * @returns the declared name and description when they are non-empty strings, and the text after the front matter;
 *   a file without readable front matter declares neither.
 */
export function readSkillText(text: string): SkillText {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (match === null) return { name: undefined, description: undefined, body: text }
  const body = text.slice(match[0].length)
  let parsed: unknown
  try {
    parsed = parseYaml(match[1] ?? '')
  } catch (_invalidYaml) {
    // Skill discovery refuses this file too, so it declares no name.
    return { name: undefined, description: undefined, body }
  }
  const field = (key: string): string | undefined => {
    const value: unknown = typeof parsed === 'object' && parsed !== null && key in parsed ? Reflect.get(parsed, key) : undefined
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
  }
  return { name: field('name'), description: field('description'), body }
}

/**
 * List a Skill folder's own regular files. Links, generated folders, and folders that hold another Skill are left out.
 * @param directory - the Skill folder.
 * @param limits - most files and bytes to accept.
 * @returns the files sorted by path.
 * @throws {SkillFolderLimitError} when the folder holds more than the limits allow.
 */
export async function listSkillFiles(directory: string, limits: SkillFolderLimits): Promise<SkillFile[]> {
  const files: SkillFile[] = []
  const pending = ['']
  let bytes = 0
  for (const folder of pending) {
    const entries = await readdir(join(directory, folder), { withFileTypes: true })
    if (folder !== '' && entries.some(entry => entry.name === SKILL_FILE)) continue
    for (const entry of entries) {
      const path = folder === '' ? entry.name : `${folder}/${entry.name}`
      if (entry.isDirectory()) {
        if (!GENERATED_FOLDERS.has(entry.name)) pending.push(path)
      } else if (entry.isFile() && !GENERATED_FILE.test(entry.name)) {
        const { size } = await lstat(join(directory, path))
        bytes += size
        files.push({ path, size })
        if (files.length > limits.maxFiles) throw new SkillFolderLimitError(`the folder holds more than ${String(limits.maxFiles)} files`)
        if (bytes > limits.maxBytes) throw new SkillFolderLimitError(`the folder holds more than ${String(limits.maxBytes)} bytes`)
      }
    }
  }
  return files.sort((left, right) => (left.path < right.path ? -1 : 1))
}

/**
 * Digest a Skill folder's own files by path and content.
 * @param directory - the Skill folder.
 * @param limits - most files and bytes to accept.
 * @returns the lowercase hexadecimal SHA-256 digest.
 * @throws {SkillFolderLimitError} when the folder holds more than the limits allow.
 */
export async function digestSkill(directory: string, limits: SkillFolderLimits): Promise<string> {
  const hash = createHash('sha256')
  for (const { path } of await listSkillFiles(directory, limits)) {
    const content = await readFile(join(directory, path))
    hash.update(`${path}\0${String(content.length)}\0`).update(content)
  }
  return hash.digest('hex')
}
