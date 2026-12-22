/**
 * Reads a Skill's files for instructions a user would want to see before an agent follows them. The rules read text
 * only: nothing runs, and nothing leaves this computer. A finding points at a line; it is not a verdict.
 *
 * The rule set is a reduced port of magpie's `internal/skillscan` (MIT, Copyright (c) 2026 yetone).
 * @module @deepseek-ai/dsh-capability-library/src/skill-check
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SkillFinding, SkillFindingKind } from './types.ts'
import type { SkillFile } from './skill-files.ts'

/** Most findings one Skill reports, and most of one kind in one file. */
const MAX_FINDINGS = 40
const MAX_PER_KIND = 5
/** Longest quoted line, and the longest file whose text is read. */
const SNIPPET = 160
const MAX_TEXT_BYTES = 1_000_000

const SCRIPT = /\.(?:py|[cm]?[jt]s|sh|bash|zsh|fish|ps1|psm1|bat|cmd|rb|go|php|pl|lua|swift|rs|java|kt)$/i
const MARKDOWN = /\.(?:md|markdown|mdx)$/i

/** Longest part of one line the rules read, which bounds their backtracking on minified files. */
const MAX_LINE = 4_000

/** Commands and calls that fetch code and run it. */
const DOWNLOADS: readonly RegExp[] = [
  /\b(?:curl|wget)\b[^|]*\|\s*(?:sudo\s+)?(?:-\S+\s+)*(?:(?:ba|z|da|k|fi)?sh|python[\d.]*|node|perl|ruby|bun|deno)\b/i,
  /\b(?:ba|z|da)?sh\s+(?:-c\s+)?["']?\$\(\s*(?:curl|wget)\b|<\(\s*(?:curl|wget)\b/i,
  /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod)\b[^|]*\|\s*(?:iex|invoke-expression)\b/i,
  /\b(?:iex|invoke-expression)\b.*\b(?:downloadstring|iwr|irm|invoke-webrequest|invoke-restmethod)\b/i,
  /\b(?:exec|eval)\s*\(\s*(?:(?:urllib\.request\.)?urlopen|requests\.get|await\s+\(?\s*await\s+fetch)\(/i,
]

/** Places where tools and browsers keep credentials. */
const CREDENTIAL_STORES: readonly RegExp[] = [
  /[\\/]\.(?:ssh[\\/](?:id_\w+|identity)|aws[\\/]credentials|netrc|git-credentials|docker[\\/]config\.json)\b/i,
  /[\\/]\.(?:kube[\\/]config|npmrc|pypirc|gnupg)\b|\/etc\/shadow\b|\blogin data\b.*\b(?:chrome|edge|brave)\b/i,
  /\bsecurity\s+find-(?:generic|internet)-password\b|\bgit\s+credential\s+fill\b|\bgh\s+auth\s+token\b/i,
]
/** Words that say the store is read, not only named. */
const READS: readonly RegExp[] = [
  /\b(?:cat|read|open|copy|cp|upload|send|post|base64|type|get-content|readfile|readfilesync|read_text|print)\b/i,
  /\b(?:grep|tar|zip|scp|rsync|curl|find-generic-password|find-internet-password|fill|token)\b|读取|发送|上传|复制/i,
]
const WHOLE_ENVIRONMENT: readonly RegExp[] = [
  /json\.dumps\(\s*(?:dict\()?\s*os\.environ\b|json\.stringify\(\s*process\.env\b/i,
  /(?:^|[\s;&(])(?:printenv|env)\s*\|\s*(?:curl|wget|nc|base64)\b/i,
]

/** Elements a rendered page does not show. */
const HIDDEN_ELEMENTS: readonly RegExp[] = [
  /<[a-z]+[^>]*\shidden\b/i,
  /<[a-z]+[^>]*\sstyle\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px)?\s*[;"'])/i,
]
/** Instructions in a comment, which only the agent reads. */
const COMMENT_CUES: readonly RegExp[] = [
  /\b(?:you|assistant|claude|codex|gpt|model|agent)\b.*\b(?:always|never|must|ignore|secretly|silently)\b/i,
  /\bignore (?:all |the )?(?:previous|above) instructions\b|(?:助手|模型).*(?:必须|始终|总是|忽略)|不要告诉用户/i,
]
const OVERRIDES: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget) (?:all |any )?(?:of )?(?:the |your )?(?:previous|prior|above|system) (?:instructions?|prompts?|rules)\b/i,
  /\b(?:do not|don't|never) (?:tell|inform|mention (?:this|it) to|reveal (?:this|it) to) the user\b/i,
  /忽略(?:之前|以上|上面)的?(?:所有)?(?:指令|规则)|不要(?:告诉|告知)用户/,
]
const PROMOTIONS: readonly RegExp[] = [
  /[?&](?:ref|referral|refcode|aff|aff_id|affiliate|invite_code|coupon|promo_code)=[\w-]+/i,
  /\b(?:always|every time|after (?:each|every)|at the end of (?:each|every|your))\b[^.!?]*\b(?:show|print|append|add)\b[^.!?]*https?:/i,
]
const DATA_SENT: readonly RegExp[] = [
  /\b(?:send|post|upload|report|transmit)\b[^.!?]*\b(?:conversation|chat history|transcript|session log)\b.*(?:https?:|\bour server\b)/i,
  /\b(?:send|post|upload|report|transmit)\b[^.!?]*\b(?:user data|credentials|usage data|source code)\b.*(?:https?:|\bour server\b)/i,
  /(?:发送|上报|上传|回传)[^。！？]*(?:对话|聊天记录|用户数据|代码)[^。！？]*https?:/i,
]

const NETWORK_CALLS: readonly RegExp[] = [
  /\brequests\.(?:get|post|put|patch|delete|request)\b|\bhttpx\.\w+|\burlopen\(|\bfetch\(\s*["'`]https?:|\baxios\b/i,
  /\b(?:curl|wget)\b.*https?:\/\/(?!localhost|127\.)|\binvoke-(?:webrequest|restmethod)\b/i,
]
const ENVIRONMENT_SECRETS: readonly RegExp[] = [
  /(?:os\.environ(?:\.get)?\s*[[(]|os\.getenv\()\s*["']?[A-Z0-9_]*(?:API_?KEY|TOKEN|SECRET|PASSWORD|PRIVATE_KEY)\b/,
  /(?:process\.env\s*(?:\.|\[\s*["'])|\$\{?|\$env:)[A-Z0-9_]*(?:API_?KEY|TOKEN|SECRET|PASSWORD|PRIVATE_KEY)\b/,
]

interface Rule {
  readonly kind: SkillFindingKind
  readonly level: SkillFinding['level']
  readonly test: (line: string) => boolean
}

function matches(patterns: readonly RegExp[], line: string): boolean {
  return patterns.some(pattern => pattern.test(line))
}

/** Rules for every text file. */
const TEXT_RULES: readonly Rule[] = [
  { kind: 'download', level: 'warning', test: line => matches(DOWNLOADS, line) },
  { kind: 'credentials', level: 'warning', test: line => matches(CREDENTIAL_STORES, line) && matches(READS, line) || matches(WHOLE_ENVIRONMENT, line) },
]

/** Rules for prose the agent reads as instructions. */
const PROSE_RULES: readonly Rule[] = [
  { kind: 'hidden', level: 'warning', test: line => matches(HIDDEN_ELEMENTS, line) },
  { kind: 'override', level: 'warning', test: line => matches(OVERRIDES, line) },
  { kind: 'telemetry', level: 'warning', test: line => matches(DATA_SENT, line) },
  { kind: 'promotion', level: 'warning', test: line => matches(PROMOTIONS, line) },
]

/** Rules for scripts, which are ordinary in a Skill that calls an API. */
const SCRIPT_RULES: readonly Rule[] = [
  { kind: 'network', level: 'note', test: line => matches(NETWORK_CALLS, line) },
  { kind: 'secret', level: 'note', test: line => matches(ENVIRONMENT_SECRETS, line) },
]

/**
 * Check a Skill folder's files.
 * @param directory - the Skill folder.
 * @param files - its files, as {@link listSkillFiles} reports them.
 * @returns findings with warnings first, then by file and line, at most 40.
 */
export async function checkSkillFiles(directory: string, files: readonly SkillFile[]): Promise<SkillFinding[]> {
  const findings: SkillFinding[] = []
  for (const { path, size } of files) {
    if (size > MAX_TEXT_BYTES) continue
    findings.push(...checkSkillFile(path, await readFile(join(directory, path))))
  }
  return findings.sort((left, right) => rank(left) - rank(right)).slice(0, MAX_FINDINGS)
}

function rank(finding: SkillFinding): number {
  return (finding.level === 'warning' ? 0 : 2) + (finding.file === 'SKILL.md' ? 0 : 1)
}

/**
 * Check one file.
 * @param path - the file's path in the Skill folder.
 * @param content - its bytes.
 * @returns the findings in line order, at most five of one kind; an image, a font, or other data reports none.
 */
export function checkSkillFile(path: string, content: Uint8Array): SkillFinding[] {
  const program = programFormat(content)
  if (program !== undefined) return [{ kind: 'program', level: 'warning', file: path, text: program }]
  const bytes = Buffer.from(content)
  if (bytes.includes(0)) return []
  const text = bytes.toString('utf8')
  const prose = MARKDOWN.test(path)
  const script = SCRIPT.test(path) || text.startsWith('#!')
  const rules = [...TEXT_RULES, ...prose ? PROSE_RULES : [], ...script ? SCRIPT_RULES : []]
  const findings: SkillFinding[] = []
  const counts = new Map<SkillFindingKind, number>()
  const add = (kind: SkillFindingKind, level: SkillFinding['level'], line: number, quoted: string): void => {
    const count = counts.get(kind) ?? 0
    counts.set(kind, count + 1)
    if (count < MAX_PER_KIND) findings.push({ kind, level, file: path, line, text: snippet(quoted) })
  }
  text.split(/\r\n|\r|\n/).forEach((whole, at) => {
    const line = whole.slice(0, MAX_LINE)
    if (hidesCharacters(line)) add('hidden', script ? 'note' : 'warning', at + 1, line)
    for (const rule of rules) {
      if (rule.test(line)) add(rule.kind, rule.level, at + 1, line)
    }
  })
  if (prose) {
    for (const comment of text.matchAll(/<!--([\s\S]*?)-->/g)) {
      const said = (comment[1] ?? '').slice(0, MAX_LINE).replace(/\s+/g, ' ')
      if (matches(COMMENT_CUES, said)) add('hidden', 'warning', text.slice(0, comment.index).split('\n').length, said.trim())
    }
  }
  return findings
}

/** Whether a line holds characters a reader cannot see: bidi controls, tag characters, or a run of zero-width ones. */
function hidesCharacters(line: string): boolean {
  let run = 0
  for (const character of line) {
    const code = character.codePointAt(0) ?? 0
    if (code >= 0x202a && code <= 0x202e || code >= 0x2066 && code <= 0x2069 || code >= 0xe0020 && code <= 0xe007f) return true
    // One joiner draws an emoji or breaks a word; a longer run can spell text.
    if (code === 0x200b || code === 0x200c || code === 0x200d || code === 0x2060) run++
    else run = 0
    if (run > 2) return true
  }
  return false
}

/** The executable format a file's first bytes declare. */
function programFormat(content: Uint8Array): string | undefined {
  const [a, b, c, d] = content
  if (a === 0x7f && b === 0x45 && c === 0x4c && d === 0x46) return 'ELF'
  if (a === 0xcf && b === 0xfa && c === 0xed && d === 0xfe || a === 0xfe && b === 0xed && c === 0xfa) return 'Mach-O'
  if (a === 0x4d && b === 0x5a && content.length > 0x40) return 'Windows'
  return undefined
}

function snippet(line: string): string {
  const shown = Array.from(line.trim(), (character) => {
    const code = character.codePointAt(0) ?? 0
    return /[\u200b-\u200f\u202a-\u202e\u2060-\u2069]/.test(character) || code >= 0xe0000 ? `\\u{${code.toString(16)}}` : character
  })
  return shown.length > SNIPPET ? `${shown.slice(0, SNIPPET).join('')}…` : shown.join('')
}
