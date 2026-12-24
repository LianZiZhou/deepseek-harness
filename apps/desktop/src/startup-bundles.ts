/**
 * Plugin scripts of the last workspace, kept in userData so the page can load them while the Host is still starting.
 * A plugin script URL names one revision of its files, so a stored copy answers exactly the URL it was saved under.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Stored index layout; another version reads as an empty store. */
const VERSION = 1
/** Host routes that serve revisioned plugin scripts. */
const PLUGIN_ROUTE = '/plugins/'

/** One stored script. */
interface StoredBundle {
  /** Path and query below the application origin. */
  readonly url: string
  /** Hex SHA-256 of the bytes, which is also the file name without its extension. */
  readonly sha256: string
}

interface StoredIndex {
  /** Scripts the Host's boot injections named, in injection order. */
  readonly injected: readonly string[]
  readonly bundles: readonly StoredBundle[]
}

/** Scripts gathered from one page load for the next store. */
interface CollectedScripts {
  /** Scripts the Host's boot injections named, in injection order. */
  readonly injected: readonly string[]
  /** Those scripts and the chunks the page requested after them. */
  readonly urls: Set<string>
}

const EMPTY: StoredIndex = { injected: [], bundles: [] }

const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')

/** Validate the stored index; the digest check keeps a stored file name inside the store. */
function parseIndex(text: string): StoredIndex {
  const value: unknown = JSON.parse(text)
  if (typeof value !== 'object' || value === null || !('version' in value) || value.version !== VERSION
    || !('injected' in value) || !isStrings(value.injected) || !('bundles' in value) || !Array.isArray(value.bundles)) return EMPTY
  const bundles = value.bundles.flatMap((row: unknown): StoredBundle[] => {
    if (typeof row !== 'object' || row === null || !('url' in row) || !('sha256' in row)) return []
    const { url, sha256 } = row
    return typeof url === 'string' && url.startsWith(PLUGIN_ROUTE) && typeof sha256 === 'string' && /^[0-9a-f]{64}$/u.test(sha256)
      ? [{ url, sha256 }] : []
  })
  return { injected: value.injected, bundles }
}

/** Script URLs named by a boot injection table, as path and query. */
function injectedScripts(injections: readonly unknown[]): string[] {
  return injections.flatMap((row): string[] => {
    if (typeof row !== 'object' || row === null || !('kind' in row) || !('src' in row) || typeof row.src !== 'string') return []
    if (row.kind !== 'script-src' && row.kind !== 'script-preload') return []
    const { pathname, search } = new URL(row.src, 'dsh-app://app/')
    return pathname.startsWith(PLUGIN_ROUTE) ? [pathname + search] : []
  })
}

/** Stored plugin scripts of one application, and the record of what the current page loads before it calls the Host. */
export class DesktopStartupBundles {
  private stored: Promise<StoredIndex>
  /** Scripts this page needs, while they are being collected for a new store. */
  private collecting: CollectedScripts | undefined
  private damaged = false
  private saving: Promise<void> = Promise.resolve()

  /** @param directory - Store directory owned by this class; created on the first save. */
  constructor(private readonly directory: string) {
    this.stored = readFile(join(directory, 'index.json'), 'utf8').then(parseIndex).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('desktop startup: stored plugin scripts are unavailable', error)
      return EMPTY
    })
  }

  /** @returns Paths and queries the loading page may request before the Host is ready. */
  async urls(): Promise<readonly string[]> {
    return (await this.stored).bundles.map(bundle => bundle.url)
  }

  /**
   * Answer a page request from the store.
   * @param request - Application request that the Host would otherwise answer.
   * @returns The stored script, or undefined when the Host must answer.
   */
  async serve(request: Request): Promise<Response | undefined> {
    const { pathname, search } = new URL(request.url)
    if (request.method !== 'GET') return undefined
    if (!pathname.startsWith(PLUGIN_ROUTE)) return undefined
    const bundle = (await this.stored).bundles.find(({ url }) => url === pathname + search)
    if (bundle === undefined) return undefined
    try {
      const bytes = await readFile(this.file(bundle))
      if (digest(bytes) !== bundle.sha256) throw new Error(`stored plugin script ${bundle.sha256} is damaged`)
      return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } })
    } catch (error) {
      this.damaged = true
      console.warn('desktop startup: loading a plugin script from the Host instead of its stored copy', error)
      return undefined
    }
  }

  /**
   * Compare the store with the scripts a ready Host names, and collect a new set when they differ.
   * @param injections - Boot injections of the Host that serves the page.
   */
  async hostReady(injections: readonly unknown[]): Promise<void> {
    const { injected, bundles } = await this.stored
    const current = injectedScripts(injections)
    if (!this.damaged && current.length === injected.length && current.every((url, index) => url === injected[index])) return
    // Chunks the page took from the store are not requested again; the Host rejects those whose revision has passed.
    const chunks = bundles.map(bundle => bundle.url).filter(url => !injected.includes(url))
    this.collecting = { injected: current, urls: new Set([...current, ...chunks]) }
  }

  /**
   * Observe a page request that the Host answers. Every plugin script precedes the page's first other Host request,
   * because plugins call the Host only once they run.
   * @param request - Forwarded application request.
   * @returns Whether the set is complete, so {@link save} has work to do.
   */
  observe(request: Request): boolean {
    if (this.collecting === undefined) return false
    const { pathname, search } = new URL(request.url)
    if (!pathname.startsWith(PLUGIN_ROUTE)) return true
    if (request.method === 'GET') this.collecting.urls.add(pathname + search)
    return false
  }

  /**
   * Replace the store with the collected scripts. An interrupted save leaves the previous store in use.
   * @param read - Reads one script from the current Host by path and query.
   * @returns Completion of this and every earlier save; a failure is logged and never rejects.
   */
  save(read: (url: string) => Promise<Response>): Promise<void> {
    const collected = this.collecting
    this.collecting = undefined
    if (collected !== undefined) this.saving = this.saving.then(() => this.replace(collected, read))
    return this.saving
  }

  private async replace(collected: CollectedScripts, read: (url: string) => Promise<Response>): Promise<void> {
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      const bundles: StoredBundle[] = []
      for (const url of collected.urls) {
        const response = await read(url)
        if (!response.ok) { await response.body?.cancel(); continue }
        const bytes = new Uint8Array(await response.arrayBuffer())
        const bundle = { url, sha256: digest(bytes) }
        await writeFile(this.file(bundle), bytes, { mode: 0o600 })
        bundles.push(bundle)
      }
      const index: StoredIndex = { injected: collected.injected, bundles }
      const pending = join(this.directory, 'index.json.pending')
      await writeFile(pending, `${JSON.stringify({ version: VERSION, ...index })}\n`, { mode: 0o600 })
      await rename(pending, join(this.directory, 'index.json'))
      this.stored = Promise.resolve(index)
      this.damaged = false
      const kept = new Set(['index.json', ...bundles.map(bundle => `${bundle.sha256}.js`)])
      for (const name of await readdir(this.directory)) if (!kept.has(name)) await rm(join(this.directory, name), { force: true })
    } catch (error) {
      console.warn('desktop startup: plugin scripts could not be stored for the next launch', error)
    }
  }

  private file(bundle: StoredBundle): string { return join(this.directory, `${bundle.sha256}.js`) }
}
