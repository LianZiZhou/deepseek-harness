/**
 * The shared layer file of one project: locating the project root, reading `.dsh/capabilities.json`, and writing it
 * atomically.
 * @module @deepseek-ai/dsh-capability-library/src/shared-layer
 */

import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { sharedLayerFile, SHARED_LAYER_VERSION, type StoredOverrides } from './spec.ts'
import type {} from './types.ts'

/** Path of the shared layer file below a project root. */
export const SHARED_LAYER_PATH = ['.dsh', 'capabilities.json'] as const

/**
 * Find the project root of a Workspace directory: the nearest directory at or above it that holds a `.git` entry,
 * the rule Skill discovery uses for project Skills, or the directory itself when none does.
 * @param directory - absolute Workspace directory.
 * @returns the project root.
 */
export async function findProjectRoot(directory: string): Promise<string> {
  let current = directory
  while (true) {
    if (await exists(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return directory
    current = parent
  }
}

/**
 * The shared layer file of a project root.
 * @param projectRoot - absolute project root.
 * @returns the absolute file path.
 */
export function sharedLayerPath(projectRoot: string): string {
  return join(projectRoot, ...SHARED_LAYER_PATH)
}

/**
 * Read a project's shared overrides. A missing file is an empty layer.
 * @param path - the shared layer file.
 * @param validName - whether one item name is acceptable for its kind.
 * @returns the overrides by kind.
 * @throws RemoteError `capability-library/invalid-shared-layer` when the file is unreadable, not JSON, fails its
 * schema, or names an unacceptable item.
 */
export async function readSharedLayer(
  path: string,
  validName: (kind: 'skill' | 'mcp', name: string) => boolean,
): Promise<StoredOverrides> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return { skills: {}, mcp: {} }
    throw invalid(path, `cannot read the file: ${String(error)}`)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    throw invalid(path, `the file is not JSON: ${(error as SyntaxError).message}`)
  }
  const parsed = sharedLayerFile.safeParse(json)
  if (!parsed.success) throw invalid(path, parsed.error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; '))
  for (const [kind, names] of [['skill', parsed.data.skills], ['mcp', parsed.data.mcp]] as const) {
    for (const name of Object.keys(names)) {
      if (!validName(kind, name)) throw invalid(path, `"${name}" is not a valid ${kind === 'skill' ? 'skill name' : 'MCP server name'}`)
    }
  }
  return { skills: parsed.data.skills, mcp: parsed.data.mcp }
}

/**
 * Write a project's shared overrides through a temporary sibling and a rename. An empty layer deletes the file, so
 * clearing every override leaves nothing to commit.
 * @param path - the shared layer file.
 * @param overrides - the complete next layer.
 */
export async function writeSharedLayer(path: string, overrides: StoredOverrides): Promise<void> {
  if (Object.keys(overrides.skills).length === 0 && Object.keys(overrides.mcp).length === 0) {
    await rm(path, { force: true })
    return
  }
  await writeJsonFile(path, { version: SHARED_LAYER_VERSION, skills: sorted(overrides.skills), mcp: sorted(overrides.mcp) })
}

/**
 * Write a JSON document with two-space indentation through a temporary sibling and a rename, creating its directory.
 * @param path - the destination file.
 * @param document - the JSON value to write.
 */
export async function writeJsonFile(path: string, document: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`)
  try {
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

/**
 * A copy of a record with its keys in locale order, so written files are stable.
 * @param record - the record to copy.
 * @returns the sorted copy.
 */
export function sorted<V>(record: Readonly<Record<string, V>>): Record<string, V> {
  return Object.fromEntries(Object.entries(record).sort(([left], [right]) => left.localeCompare(right)))
}

function invalid(path: string, reason: string): RemoteError {
  return new RemoteError(
    'capability-library/invalid-shared-layer',
    `capability-library: ${path} is invalid: ${reason}. Fix or delete the file.`,
    { path, reason },
  )
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (_missing) {
    // An absent or unreadable `.git` candidate does not mark a project root; keep walking upward.
    return false
  }
}

/**
 * The `code` property of a thrown value, such as a Node.js system error code.
 * @param error - the thrown value.
 * @returns the code, or undefined when the value has none.
 */
export function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}
