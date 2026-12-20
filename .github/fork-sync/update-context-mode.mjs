/** Move the context-mode engine to the newest stable npm release that pnpm's release-age rule admits. Run from the repository root. */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const pkg = 'context-mode'
const manifestPath = 'packages/experimental/context-mode/package.json'
const lockPath = 'pnpm-lock.yaml'
/** pnpm's default `minimumReleaseAge`, which the workspace keeps. */
export const MINIMUM_RELEASE_AGE_MS = 24 * 60 * 60 * 1000

function parts(version) {
  return /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u.test(version) ? version.split('.').map(BigInt) : undefined
}

function newer(a, b) {
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] > b[index]
  return false
}

/**
 * Pick the release to move to.
 * @param times npm `time` metadata: version to ISO publish time, plus `created` and `modified`.
 * @param current the exact version the manifest pins.
 * @param now the current time in milliseconds.
 * @returns the newest stable version above `current` published at least the release age ago, or undefined.
 */
export function pickVersion(times, current, now) {
  const base = parts(current)
  if (base === undefined) throw new Error(`Expected an exact stable pin, found ${JSON.stringify(current)}`)
  let best
  for (const [version, published] of Object.entries(times)) {
    const candidate = parts(version)
    if (candidate === undefined || now - Date.parse(published) < MINIMUM_RELEASE_AGE_MS) continue
    if (newer(candidate, base) && (best === undefined || newer(candidate, parts(best)))) best = version
  }
  return best
}

/**
 * Replace the exact pin in the manifest text.
 * @param manifest the manifest file contents.
 * @param current the pinned version.
 * @param target the version to pin.
 * @returns the updated contents.
 */
export function pin(manifest, current, target) {
  const before = `"${pkg}": "${current}"`
  if (manifest.indexOf(before) < 0 || manifest.indexOf(before) !== manifest.lastIndexOf(before)) {
    throw new Error(`Expected exactly one ${before} in ${manifestPath}`)
  }
  return manifest.replace(before, `"${pkg}": "${target}"`)
}

function update() {
  const manifest = readFileSync(manifestPath, 'utf8')
  const current = JSON.parse(manifest).dependencies[pkg]
  const times = JSON.parse(execFileSync('npm', ['view', '--registry=https://registry.npmjs.org', pkg, 'time', '--json'], { encoding: 'utf8' }))
  const target = pickVersion(times, current, Date.now())
  if (target === undefined) {
    console.log(`Skipping: ${pkg}@${current} is the newest admitted release.`)
    return
  }
  const lock = readFileSync(lockPath, 'utf8')
  console.log(`Updating ${pkg} from ${current} to ${target}.`)
  writeFileSync(manifestPath, pin(manifest, current, target))
  try {
    execFileSync('pnpm', ['install', '--no-frozen-lockfile'], { stdio: 'inherit' })
  } catch (error) {
    writeFileSync(manifestPath, manifest)
    writeFileSync(lockPath, lock)
    throw error
  }
}

if (import.meta.main) update()
