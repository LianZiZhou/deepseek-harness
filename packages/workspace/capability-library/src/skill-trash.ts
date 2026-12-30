/**
 * 每次回收独占一个子目录；原目录名和技能名分别保留，恢复不接受客户端路径。
 * @module @deepseek-ai/dsh-capability-library/src/skill-trash
 */

import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, rename, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import { standaloneSkill } from './skill-management.ts'
import type { RecycledSkill, SkillTrashId } from './types.ts'

function trashRoot(root: string): string {
  return join(dirname(root), 'skill-trash')
}

function entryPath(skill: RecycledSkill): string {
  return join(trashRoot(dirname(skill.directory)), skill.id, skill.name)
}

async function info(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

/** 同卷移动，无法移动时保留原件。
 * @param name - 当前技能名。
 * @param directory - 已校验的独立技能目录。
 */
export async function recycleSkill(name: string, directory: string): Promise<void> {
  const root = trashRoot(dirname(directory))
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (!(await lstat(root)).isDirectory()) throw /* plain-error: the caller reports it as a coded error. */ new Error('Skill trash is not a directory')
  const record = join(root, `${Date.now()}-${randomUUID()}`)
  await mkdir(record, { mode: 0o700 })
  const target = join(record, name)
  await mkdir(target)
  await rename(directory, join(target, basename(directory)))
}

/** 从当前工作区及用户根的回收记录中推导原目录，只读取普通目录。
 * @param roots - 当前有效的技能根目录。
 * @returns 仍保留完整目录的记录。
 */
export async function listRecycledSkills(roots: ReadonlyMap<string, string>): Promise<RecycledSkill[]> {
  const skills: RecycledSkill[] = []
  for (const root of new Set(roots.values())) {
    const trash = trashRoot(root)
    if (!(await info(dirname(root)))?.isDirectory() || !(await info(trash))?.isDirectory()) continue
    for (const record of await readdir(trash, { withFileTypes: true })) {
      if (!record.isDirectory() || !/^[0-9]+-[0-9a-f-]{36}$/.test(record.name)) continue
      const path = join(trash, record.name)
      const [name, extra] = await readdir(path, { withFileTypes: true })
      if (extra || !name?.isDirectory() || !isSkillName(name.name)) continue
      const [payload, other] = await readdir(join(path, name.name), { withFileTypes: true })
      if (other || !payload?.isDirectory()) continue
      skills.push({
        id: brandString<SkillTrashId>(record.name), name: name.name,
        directory: join(root, payload.name), removedAt: Number.parseInt(record.name, 10),
      })
    }
  }
  return skills.sort((a, b) => b.removedAt - a.removedAt)
}

/** 仅在原位置仍为空缺时还原；不移除任何已存在的文件、链接或目录。
 * @param skill - 由本次回收列表解析的记录。
 * @returns 还原结果；目录移动失败时原件留在回收目录。
 */
export async function restoreSkill(skill: RecycledSkill): Promise<'restored' | 'conflict' | 'failed'> {
  const path = entryPath(skill)
  const payload = join(path, basename(skill.directory))
  if (!(await standaloneSkill(payload)) || !(await info(dirname(skill.directory)))?.isDirectory()) return 'failed'
  if (await info(skill.directory)) return 'conflict'
  await rename(payload, skill.directory)
  for (const empty of [path, dirname(path)]) {
    try {
      await rmdir(empty)
    } catch (_cleanupError) {
      // 已移动的技能不再属于回收记录，空目录不影响后续列举。
      break
    }
  }
  return 'restored'
}
