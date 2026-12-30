/**
 * 按注册器名称汇总本地候选项。只有独立、未被其他同名来源遮蔽的目录可移动。
 * @module @deepseek-ai/dsh-capability-library/src/skill-management
 */

import { lstat, readdir } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { resolveAgentsHome, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { SkillCatalogSnapshot, SkillCandidate, SkillSummary } from '@deepseek-ai/dsh-skill'
import type { SkillDiscoveryConfig } from './index.ts'
import type { CapabilityItemView, CapabilitySkillSelection } from './types.ts'

/** 当前项目和用户配置允许操作的技能根目录，按发现来源区分。
 * @param config - 与发现器相同的用户目录配置。
 * @param projectRoot - 已解析的项目目录。
 * @returns 当前请求可使用的根目录。
 */
export function skillRoots(config: SkillDiscoveryConfig, projectRoot?: string): Map<string, string> {
  const roots = new Map([
    ['user-dsh', join(resolveDshHome(config.dshHome), 'skills')],
    ['user-agents', join(resolveAgentsHome(config.agentsHome), 'skills')],
  ])
  if (projectRoot !== undefined) {
    roots.set('project-dsh', join(projectRoot, '.dsh', 'skills'))
    roots.set('project-agents', join(projectRoot, '.agents', 'skills'))
  }
  return roots
}

/** 已合并来源的技能。可写目录来自本次扫描，不能由请求指定。 */
export interface ManagedSkill {
  readonly summary: SkillSummary
  readonly identity: NonNullable<CapabilityItemView['skill']>
  readonly writable?: string
}

function directoryOf(skill: SkillSummary): string | undefined {
  const base = skill.resourceBase
  return base?.kind === 'directory' && base.host === undefined ? base.path : undefined
}

/** 比对调用方预览的目录；只有未绑定目录的旧请求可仅凭名称匹配。
 * @param skill - 当前生效的技能。
 * @param selection - 本次操作预览的名称到目录映射。
 * @returns 是否可以无歧义地选择该技能。
 */
export function matchesSelection(skill: ManagedSkill, selection: CapabilitySkillSelection): boolean {
  const { directories } = selection
  if (skill.identity.conflicts.length > 0) return false
  if (directories === undefined) return true
  const name = skill.summary.name
  const directory = Object.hasOwn(directories, name) ? directories[name] : undefined
  return directory === skill.identity.directory
}

/** 合并私有发现层和已注册技能；同一文件被多个提供方报告时只计一次。
 * @param registered - 注册器全局层。
 * @param candidates - 文件发现器的完整候选列表。
 * @param roots - 当前项目和用户的技能根目录。
 * @returns 每个名称的优先来源及其他相同名称的位置。
 */
export function managedSkills(
  registered: SkillCatalogSnapshot, candidates: readonly SkillCandidate[], roots: ReadonlyMap<string, string>,
): Map<string, ManagedSkill> {
  const byName = new Map<string, Map<string, SkillSummary>>()
  const ordered = [...candidates].sort((a, b) => a.rank - b.rank)
  for (const skill of [...ordered, ...registered.skills]) {
    const sources = byName.get(skill.name) ?? new Map<string, SkillSummary>()
    const location = skill.path ?? directoryOf(skill) ?? skill.provider
    if (!sources.has(location)) sources.set(location, skill)
    byName.set(skill.name, sources)
  }
  const skills = new Map<string, ManagedSkill>()
  for (const [name, sources] of byName) {
    const [summary, ...others] = sources.values()
    if (summary === undefined) continue
    const directory = directoryOf(summary)
    const conflicts = others.map(skill => skill.path ?? directoryOf(skill) ?? skill.provider)
    const occupied = directory !== undefined && registered.skills.some((skill) => {
      if (skill.name === name) return false
      const path = directoryOf(skill) ?? skill.path
      return path === directory || path?.startsWith(directory + sep)
    })
    const writable = directory !== undefined && !occupied && conflicts.length === 0 && registered.complete
      && summary.path === join(directory, 'SKILL.md') && dirname(directory) === roots.get(summary.source)
    skills.set(name, {
      summary,
      identity: { origin: summary.source, conflicts, ...directory === undefined ? {} : { directory } },
      ...writable ? { writable: directory } : {},
    })
  }
  return skills
}

/** 拒绝目录链接、指令文件链接，以及包含其他技能的共享目录。
 * @param directory - 已确认位于可写根下的技能目录。
 * @returns 是否可以独立移动或更新；无法核对时拒绝操作。
 */
export async function standaloneSkill(directory: string): Promise<boolean> {
  try {
    for (const path of [dirname(dirname(directory)), dirname(directory), directory]) {
      if (!(await lstat(path)).isDirectory()) return false
    }
    if (!(await lstat(join(directory, 'SKILL.md'))).isFile()) return false
    const pending = [directory]
    for (const current of pending) {
      for (const entry of await readdir(current, { withFileTypes: true })) {
        if (current !== directory && entry.name.toLowerCase() === 'skill.md') return false
        if (entry.isDirectory() && entry.name !== '.git') pending.push(join(current, entry.name))
      }
    }
    return true
  } catch (_unreadable) {
    // 无法排除共享目录时，不向调用方提供可写目标。
    return false
  }
}
