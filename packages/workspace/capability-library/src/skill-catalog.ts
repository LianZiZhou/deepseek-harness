/**
 * The public Skill catalog on skills.sh: its most installed and trending Skills, its search, and the description each
 * Skill's page carries. Lists and descriptions are kept on disk so the page opens while the site is unreachable.
 * @module @deepseek-ai/dsh-capability-library/src/skill-catalog
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { mapLimited } from './map-limited.ts'
import { readWeb, WebReadError, type WebReadOptions } from './web-source.ts'
import type { SkillCatalogEntry, SkillCatalogValue } from './types.ts'

/** Where the catalog is read and kept. */
export interface SkillCatalogOptions {
  /** The site's origin. */
  readonly url: string
  /** Folder of the cached lists. */
  readonly cache: string
  /** Milliseconds a cached list is used before the site is asked again. */
  readonly cacheMs: number
  readonly timeoutMs: number
  readonly signal: AbortSignal
}

const entry = z.object({
  source: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  skillId: z.string().min(1),
  name: z.string().min(1),
  installs: z.number().optional(),
  isOfficial: z.boolean().optional(),
})
type CatalogSkill = z.infer<typeof entry>
const storedList = z.object({ at: z.number(), skills: z.array(entry) })
const summaries = z.record(z.string(), z.string())

const MAX_LIST_BYTES = 8 << 20
const MAX_PAGE_BYTES = 2 << 20
const SEARCH_LIMIT = 200
/** Pages read at once for descriptions. */
const PAGE_READS = 6
/** Marks the start of the list in a page's data, which is JSON inside a JavaScript string. */
const LIST_MARK = 'initialSkills\\":'

/** Reads the catalog. */
export class SkillCatalog {
  private popular: { readonly at: number; readonly skills: readonly CatalogSkill[] } | undefined
  private refreshing: Promise<void> | undefined
  private known: Promise<Record<string, string>> | undefined

  /** @param options - the site, the cache folder, and deadlines. */
  constructor(private readonly options: SkillCatalogOptions) {}

  /**
   * List the most installed Skills, or those a query matches: known Skills first, then what the site's search adds.
   * @param query - words in the name or repository; empty lists popular Skills, one of each repository first.
   * @returns the Skills, with the message of a refused read when only cached Skills are listed.
   */
  async search(query: string): Promise<SkillCatalogValue> {
    const wanted = query.trim().toLowerCase()
    let failure: string | undefined
    try {
      await this.refresh()
    } catch (error) {
      failure = messageOf(error)
    }
    const popular = this.popular?.skills ?? []
    if (wanted === '') return { skills: byRepository(popular).map(view), ...failure === undefined ? {} : { failure } }
    const words = wanted.split(/\s+/)
    const matching = popular.filter((skill) => {
      const text = `${skill.name} ${skill.source} ${skill.skillId}`.toLowerCase()
      return words.every(word => text.includes(word))
    })
    if (wanted.length < 2) return { skills: matching.map(view) }
    try {
      const found = await this.searchSite(wanted)
      const known = new Set(matching.map(idOf))
      return { skills: [...matching, ...found.filter(skill => !known.has(idOf(skill)))].map(view) }
    } catch (error) {
      return { skills: matching.map(view), failure: messageOf(error) }
    }
  }

  /**
   * Read what each Skill says it is for, from its catalog page. A description is kept once read.
   * @param ids - `<owner>/<repo>/<skill>` ids; others are ignored.
   * @returns descriptions by id; a Skill whose page has none or cannot be read is absent.
   */
  async describe(ids: readonly string[]): Promise<Record<string, string>> {
    const file = join(this.options.cache, 'skill-summaries.json')
    const known = await (this.known ??= readStored(file, summaries).then(stored => stored ?? {}))
    const missing = ids.filter(id => known[id] === undefined && /^[\w.-]+\/[\w.-]+\/[^/\s]+$/.test(id))
    const read = await mapLimited(missing, PAGE_READS, async (id) => {
      try {
        known[id] = pageSummary(await this.read(`/${id.split('/').map(encodeURIComponent).join('/')}`, 'text/html', MAX_PAGE_BYTES))
        return true
      } catch (error) {
        // The card stays without a description and the next listing asks again.
        if (error instanceof WebReadError) return false
        throw error
      }
    })
    if (read.includes(true)) await writeStored(file, known)
    return Object.fromEntries(ids.flatMap(id => known[id] === undefined || known[id] === '' ? [] : [[id, known[id]]]))
  }

  /** Bring the popular list up to date: from memory, then from disk, then from the site. */
  private async refresh(): Promise<void> {
    const file = join(this.options.cache, 'skills.json')
    this.popular ??= await readStored(file, storedList)
    if (this.popular !== undefined && Date.now() - this.popular.at < this.options.cacheMs) return
    this.refreshing ??= this.fetchPopular().then(async (skills) => {
      this.popular = { at: Date.now(), skills }
      await writeStored(file, this.popular)
    }).finally(() => { this.refreshing = undefined })
    await this.refreshing
  }

  private async fetchPopular(): Promise<CatalogSkill[]> {
    const [popular, trending] = await Promise.all([
      this.pageList('/'),
      // The front page alone is a complete list; the trending page only adds newer Skills to it.
      this.pageList('/trending').catch((error: unknown) => { if (error instanceof WebReadError) return []; throw error }),
    ])
    const known = new Set(popular.map(idOf))
    // The trending page counts recent installations, which would read as a total beside the others.
    return [...popular, ...trending.filter(skill => !known.has(idOf(skill))).map(({ installs: _recent, ...skill }) => skill)]
  }

  private async pageList(path: string): Promise<CatalogSkill[]> {
    const page = await this.read(path, 'text/html', MAX_LIST_BYTES)
    const start = page.indexOf(LIST_MARK)
    if (start === -1) throw new WebReadError('the catalog page has no Skill list')
    const text = page.slice(start + LIST_MARK.length, start + LIST_MARK.length + MAX_LIST_BYTES).replace(/\\(["\\])/g, '$1')
    return usable(parseJson(arrayText(text)))
  }

  private async searchSite(query: string): Promise<CatalogSkill[]> {
    const parameters = new URLSearchParams({ q: query, limit: String(SEARCH_LIMIT) })
    const body = z.object({ skills: z.array(z.unknown()) }).safeParse(parseJson(await this.read(`/api/search?${parameters.toString()}`, 'application/json', MAX_LIST_BYTES)))
    if (!body.success) throw new WebReadError('the catalog search answered in an unknown format')
    return usable(body.data.skills)
  }

  private read(path: string, accept: string, maxBytes: number): Promise<string> {
    const options: WebReadOptions = { timeoutMs: this.options.timeoutMs, maxBytes, signal: this.options.signal }
    return readWeb(`${this.options.url.replace(/\/+$/, '')}${path}`, accept, options)
  }
}

/** The JSON array a text starts with, up to its closing bracket outside strings. */
function arrayText(text: string): string {
  let depth = 0
  let quoted = false
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    if (quoted) {
      if (char === '\\') at++
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === '[' || char === '{') depth++
    else if ((char === ']' || char === '}') && --depth === 0) return text.slice(0, at + 1)
  }
  throw new WebReadError('the catalog page ends inside its Skill list')
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (_invalid) {
    // The parser's message quotes the page, which says nothing to the user.
    throw new WebReadError('the catalog answered with invalid JSON')
  }
}

/** The entries this library can install; the catalog also lists sources outside GitHub. */
function usable(rows: unknown): CatalogSkill[] {
  if (!Array.isArray(rows)) throw new WebReadError('the catalog answered in an unknown format')
  return rows.flatMap((row: unknown) => {
    const parsed = entry.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
}

/** The first Skill of each repository, then each one's second, so that no publisher fills the first page. */
function byRepository(skills: readonly CatalogSkill[]): CatalogSkill[] {
  const counts = new Map<string, number>()
  const rounds: CatalogSkill[][] = []
  for (const skill of skills) {
    const round = counts.get(skill.source) ?? 0
    counts.set(skill.source, round + 1)
    ;(rounds[round] ??= []).push(skill)
  }
  return rounds.flat()
}

/** The page's description, unless it is the sentence the site writes for every Skill. */
function pageSummary(page: string): string {
  const content = /<meta\s+name="description"\s+content="([^"]*)"/i.exec(page)?.[1] ?? ''
  const text = content.replace(/&(?:amp|quot|lt|gt|#x27|#39);/g, code => ({ '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>' })[code] ?? '\'').trim()
  return /^(?:Install|Discover|Browse) /.test(text) ? '' : text
}

function idOf(skill: CatalogSkill): string {
  return `${skill.source}/${skill.skillId}`
}

function view(skill: CatalogSkill): SkillCatalogEntry {
  return {
    id: idOf(skill), source: skill.source, skill: skill.skillId, name: skill.name, official: skill.isOfficial === true,
    ...skill.installs === undefined ? {} : { installs: skill.installs },
  }
}

async function readStored<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  try {
    return schema.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (_absentOrStale) {
    // The cache is rebuilt from the site.
    return undefined
  }
}

async function writeStored(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${String(process.pid)}.tmp`
  await writeFile(temporary, JSON.stringify(value))
  await rename(temporary, file)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
