import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, type MockInstance, onTestFinished, vi } from 'vitest'
import { DesktopStartupBundles } from '../src/startup-bundles.ts'

const MODULES = '/plugins/modules/client.js?rev=1'
const COMBO = '/plugins/??a/client.js,b/client.js&rev=1'
const CHUNK = '/plugins/a/client.panel.js?rev=1'
const injections = (...urls: string[]) => [
  { kind: 'script', body: 'inline' }, { kind: 'script-preload', src: urls[0]! },
  ...urls.slice(1).map(src => ({ kind: 'script-src', src })), { kind: 'script-src', src: '/assets/other.js' }, null,
]
const page = (url: string, init?: RequestInit) => new Request(`dsh-app://app${url}`, init)

let directory: string
let warn: MockInstance<typeof console.warn>

beforeEach(() => {
  directory = join(mkdtempSync(join(tmpdir(), 'desktop-startup-bundles-')), 'startup-bundles')
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warn.mockRestore(); rmSync(join(directory, '..'), { recursive: true, force: true }) })
})

/** A Host serving `scripts`, and one page load that requests `requested` before its first other Host request. */
async function launch(bundles: DesktopStartupBundles, scripts: Record<string, string>, injected: string[], requested: string[] = injected) {
  const read = vi.fn(async (url: string) => url in scripts ? new Response(scripts[url]) : new Response(null, { status: 404 }))
  await bundles.hostReady(injections(...injected))
  for (const url of requested) if (await bundles.serve(page(url)) === undefined) expect(bundles.observe(page(url))).toBe(false)
  const complete = bundles.observe(page('/api/session/list'))
  if (complete) await bundles.save(read)
  return { complete, read: read.mock.calls.map(([url]) => url) }
}

const text = async (bundles: DesktopStartupBundles, url: string): Promise<string | undefined> => (await bundles.serve(page(url)))?.text()

it('keeps the scripts a page loaded and serves them to the next launch before its Host is ready', async () => {
  const first = new DesktopStartupBundles(directory)
  expect(await first.urls()).toEqual([])
  const scripts = { [MODULES]: 'modules', [COMBO]: 'combo', [CHUNK]: 'chunk' }
  expect(await launch(first, scripts, [MODULES, COMBO], [MODULES, COMBO, CHUNK]))
    .toEqual({ complete: true, read: [MODULES, COMBO, CHUNK] })

  const second = new DesktopStartupBundles(directory)
  expect(await second.urls()).toEqual([MODULES, COMBO, CHUNK])
  const response = await second.serve(page(COMBO))
  expect(response?.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
  expect(await response?.text()).toBe('combo')
  expect(await launch(second, scripts, [MODULES, COMBO], [MODULES, COMBO, CHUNK])).toEqual({ complete: false, read: [] })
})

it('answers only stored plugin scripts', async () => {
  const bundles = new DesktopStartupBundles(directory)
  await launch(bundles, { [MODULES]: 'modules' }, [MODULES])
  expect(await text(bundles, MODULES)).toBe('modules')
  expect(await text(bundles, '/plugins/modules/client.js?rev=2')).toBeUndefined()
  expect(await text(bundles, '/api/session/list')).toBeUndefined()
  expect(await bundles.serve(page(MODULES, { method: 'HEAD' }))).toBeUndefined()
})

it('replaces the stored set when the Host names other scripts, keeping chunks that still exist', async () => {
  await launch(new DesktopStartupBundles(directory), { [MODULES]: 'modules', [COMBO]: 'combo', [CHUNK]: 'chunk' },
    [MODULES, COMBO], [MODULES, COMBO, CHUNK])
  const updated = COMBO.replace('rev=1', 'rev=2')
  const second = new DesktopStartupBundles(directory)
  expect(await launch(second, { [MODULES]: 'modules', [updated]: 'combo 2', [CHUNK]: 'chunk' }, [MODULES, updated])).toMatchObject({ complete: true })
  expect(await second.urls()).toEqual([MODULES, updated, CHUNK])
  expect(await text(second, updated)).toBe('combo 2')
  // One file per stored script and the index; the replaced combo is gone.
  expect(readdirSync(directory)).toHaveLength(4)

  const third = new DesktopStartupBundles(directory)
  await launch(third, { [MODULES]: 'modules 3' }, [MODULES])
  expect(await third.urls()).toEqual([MODULES])
})

it('loads a damaged script from the Host and stores it again', async () => {
  const scripts = { [MODULES]: 'modules', [COMBO]: 'combo' }
  await launch(new DesktopStartupBundles(directory), scripts, [MODULES, COMBO])
  const { bundles: [stored] } = JSON.parse(readFileSync(join(directory, 'index.json'), 'utf8')) as { bundles: { sha256: string }[] }
  writeFileSync(join(directory, `${stored!.sha256}.js`), 'truncated')
  const second = new DesktopStartupBundles(directory)
  expect(await text(second, MODULES)).toBeUndefined()
  expect(warn).toHaveBeenCalledOnce()
  expect((await launch(second, scripts, [MODULES, COMBO])).read).toEqual([MODULES, COMBO])
  expect(await text(new DesktopStartupBundles(directory), MODULES)).toBe('modules')
})

it.each([
  '', '{invalid', 'null', '{"version":2,"injected":[],"bundles":[]}', '{"version":1,"injected":[1],"bundles":[]}', '{"version":1,"injected":[],"bundles":{}}',
  JSON.stringify({ version: 1, injected: [MODULES], bundles: [null, { url: MODULES }, { url: MODULES, sha256: '../../secret' }, { url: '/api/read', sha256: 'a'.repeat(64) }] }),
])('starts from the Host after an unusable index: %s', async (index) => {
  await launch(new DesktopStartupBundles(directory), { [MODULES]: 'modules' }, [MODULES])
  writeFileSync(join(directory, 'index.json'), index)
  const bundles = new DesktopStartupBundles(directory)
  expect(await bundles.urls()).toEqual([])
  expect(await text(bundles, MODULES)).toBeUndefined()
})

it('keeps the previous set after a failed save', async () => {
  await launch(new DesktopStartupBundles(directory), { [MODULES]: 'modules' }, [MODULES])
  const second = new DesktopStartupBundles(directory)
  await second.hostReady(injections(COMBO))
  expect(second.observe(page('/api/session/list'))).toBe(true)
  await expect(second.save(async () => { throw new Error('Host stopped') })).resolves.toBeUndefined()
  expect(warn).toHaveBeenCalledOnce()
  expect(await text(new DesktopStartupBundles(directory), MODULES)).toBe('modules')
})

it.skipIf(process.platform === 'win32')('stores scripts readable only by the current account', async () => {
  await launch(new DesktopStartupBundles(directory), { [MODULES]: 'modules' }, [MODULES])
  expect(statSync(directory).mode & 0o777).toBe(0o700)
  for (const name of readdirSync(directory)) expect(statSync(join(directory, name)).mode & 0o777).toBe(0o600)
})
