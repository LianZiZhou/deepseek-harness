/**
 * 工作区的目录，以及项目文件 `<projectRoot>/.dsh/scenario-kit.json` 中的默认套件。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { findProjectRoot } from '@deepseek-ai/dsh-capability-library'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { errorText } from './errors.ts'

/** A project's shared default-kit file, relative to its project root. */
export const SHARED_DEFAULT_PATH = ['.dsh', 'scenario-kit.json'] as const

/** Format version of the shared default-kit file. */
export const SHARED_DEFAULT_VERSION = 1

const sharedDefaultFile = z.object({
  version: z.const(SHARED_DEFAULT_VERSION).required(),
  default: z.string().required(),
})

/**
 * 读出一个已登记工作区的主目录。
 * @param ctx - 能够访问工作区服务的上下文。
 * @param workspaceId - 工作区。
 * @returns 主目录；没有工作区服务或工作区没有登记时为 undefined。
 */
export function workspaceDirectory(ctx: Context, workspaceId: WorkspaceId): string | undefined {
  const registry = ctx.get('workspaceRegistry')
  const workspace = registry?.get(workspaceId)
  return registry === undefined || workspace === undefined ? undefined : registry.environments.mainDirectory(workspace.defaultEnvironmentId)
}

/**
 * 读取项目文件中的默认套件。
 * @param directory - 工作区的主目录。
 * @returns 套件 id；文件不存在时为 undefined。
 * @throws RemoteError `scenario-kit/invalid-shared-default`，文件不能读取或内容无效时。
 */
export async function readSharedDefault(directory: string): Promise<string | undefined> {
  const path = await sharedDefaultPath(directory)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw sharedDefaultError(path, error)
  }
  try {
    const value: unknown = JSON.parse(text)
    // The schema call validates the value; its parameter type names the accepted input.
    return sharedDefaultFile(value as { version: 1; default: string }).default
  } catch (error) {
    throw sharedDefaultError(path, error)
  }
}

/**
 * 写入或删除项目文件中的默认套件。写入先落在同目录的临时文件，再改名替换。
 * @param directory - 工作区的主目录。
 * @param kit - 套件 id；`null` 删除文件。
 */
export async function writeSharedDefault(directory: string, kit: string | null): Promise<void> {
  const path = await sharedDefaultPath(directory)
  if (kit === null) {
    await rm(path, { force: true })
    return
  }
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`
  await writeFile(temporary, `${JSON.stringify({ version: SHARED_DEFAULT_VERSION, default: kit }, null, 2)}\n`)
  try {
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

async function sharedDefaultPath(directory: string): Promise<string> {
  return join(await findProjectRoot(directory), ...SHARED_DEFAULT_PATH)
}

function sharedDefaultError(path: string, cause: unknown): RemoteError {
  const reason = errorText(cause)
  return new RemoteError('scenario-kit/invalid-shared-default', `scenario-kits: ${path} is invalid: ${reason}`, { path, reason }, { cause })
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}
