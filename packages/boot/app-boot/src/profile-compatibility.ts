/** Profile-local compatibility permissions readable before any Cordis plugins load. */
import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'semver'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { getDshRuntimeVersion } from './plugin-compatibility.ts'

/** Independent profile metadata; neither package manifests nor Cordis patches carry grants. */
export const PROFILE_COMPATIBILITY_FILENAME = 'compatibility.json'

/** Profile metadata holding the legacy plugin compatibility switch, apart from the exact-version exemptions. */
export const PROFILE_LEGACY_PLUGINS_FILENAME = 'legacy-plugins.json'

/** Published and scoped npm package names, as npm accepts them in a manifest dependency key. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/

/** Whether a decoded record accepts only exact DSH versions. */
function isVersionList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(version => typeof version === 'string' && isExactPluginVersion(version))
}

/** Test whether an exemption names a canonical exact SemVer, including build metadata.
 * @param value Version supplied by a manifest or user.
 * @returns False for ranges, prefixes, whitespace, and malformed versions.
 */
export function isExactPluginVersion(value: string): boolean {
  const parsed = parse(value)
  return parsed !== null && value === `${parsed.version}${parsed.build.length === 0 ? '' : `+${parsed.build.join('.')}`}`
}

/** Validate one explicit exemption without granting it.
 * @param packageVersion Exact npm package-name@version, never an installation spec or range.
 * @param runtimeVersion Exact DSH version, including prerelease and build metadata.
 * @throws When either identity is not canonical.
 */
export function validatePluginVersionExemption(packageVersion: string, runtimeVersion: string): void {
  const separator = packageVersion.lastIndexOf('@')
  if (separator <= 0 || !PACKAGE_NAME.test(packageVersion.slice(0, separator))
    || !isExactPluginVersion(packageVersion.slice(separator + 1)) || !isExactPluginVersion(runtimeVersion)) {
    throw new Error('Version exemptions require an exact npm package-name@version and an exact DSH runtime version')
  }
}

/** What one profile's compatibility file currently authorizes, and what is wrong with it. */
export interface ProfileCompatibility {
  /** Accepted exact package-name@version keys mapped to their allowed DSH versions. */
  readonly exemptions: Record<string, string[]>
  /** Whether legacy plugin compatibility admits every plugin whose DSH requirements reject the running version. */
  readonly allowIncompatible: boolean
  /** Human-readable problems in either file; empty when every record was accepted. */
  readonly warnings: string[]
  /**
   * Whether the exemption file holds nothing this reader rejected, so a grant or revocation may rewrite it.
   * A false value means writing would discard content the user must repair by hand.
   */
  readonly rewritable: boolean
}

/** Read the profile's compatibility files without loading plugins.
 * A missing exemption file authorizes nothing. An unreadable or unparsable file authorizes nothing and is
 * reported instead of failing, so a bad file can never make the profile unusable; rejected records
 * are skipped while the remaining valid ones still apply.
 * @param profileDir Absolute profile directory.
 * @returns Accepted exemptions plus every problem found; no manifest fallback is used.
 */
export function readProfileCompatibility(profileDir: string): ProfileCompatibility {
  const exemptions = readExemptionFile(profileDir)
  const legacy = readProfileLegacyPlugins(profileDir)
  return { ...exemptions, allowIncompatible: legacy.enabled, warnings: [...exemptions.warnings, ...legacy.warnings] }
}

/** The exemption file's accepted records, problems, and whether a grant may rewrite it. */
type ExemptionFile = Omit<ProfileCompatibility, 'allowIncompatible'>

function readExemptionFile(profileDir: string): ExemptionFile {
  const filename = join(profileDir, PROFILE_COMPATIBILITY_FILENAME)
  const unreadable = (reason: string): ExemptionFile =>
    ({ exemptions: {}, warnings: [`${filename} ${reason}; treating the profile as having no exemptions`], rewritable: false })
  let text: string
  try { text = readFileSync(filename, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exemptions: {}, warnings: [], rewritable: true }
    return unreadable(`cannot be read (${String(error)})`)
  }
  let value: unknown
  try { value = JSON.parse(text) }
  catch (error) { return unreadable(`is not valid JSON (${String(error)})`) }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return unreadable('must map exact package@version keys to DSH version lists')
  }
  const exemptions: Record<string, string[]> = {}
  const warnings: string[] = []
  for (const [key, versions] of Object.entries(value as Record<string, unknown>)) {
    const separator = key.lastIndexOf('@')
    if (separator <= 0 || !PACKAGE_NAME.test(key.slice(0, separator)) || !isExactPluginVersion(key.slice(separator + 1))) {
      warnings.push(`${filename}: ${JSON.stringify(key)} is not an exact package-name@version key; the record is ignored`)
      continue
    }
    if (!isVersionList(versions)) {
      warnings.push(`${filename}: ${key} must contain a list of exact DSH versions; the record is ignored`)
      continue
    }
    exemptions[key] = versions
  }
  return { exemptions, warnings, rewritable: warnings.length === 0 }
}

/** Read the profile's legacy plugin compatibility switch.
 * A missing file leaves the switch off. An unreadable or malformed file also leaves it off and is reported, so a
 * damaged file never admits incompatible plugins.
 * @param profileDir Absolute profile directory.
 * @returns Whether the switch is on, plus every problem found.
 */
export function readProfileLegacyPlugins(profileDir: string): { enabled: boolean; warnings: string[] } {
  const filename = join(profileDir, PROFILE_LEGACY_PLUGINS_FILENAME)
  const off = (reason: string): { enabled: boolean; warnings: string[] } =>
    ({ enabled: false, warnings: [`${filename} ${reason}; legacy plugin compatibility stays off`] })
  let text: string
  try { text = readFileSync(filename, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: false, warnings: [] }
    return off(`cannot be read (${String(error)})`)
  }
  let value: unknown
  try { value = JSON.parse(text) }
  catch (error) { return off(`is not valid JSON (${String(error)})`) }
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || typeof (value as Record<string, unknown>).allowIncompatible !== 'boolean') {
    return off('must be an object with a boolean allowIncompatible field')
  }
  return { enabled: (value as { allowIncompatible: boolean }).allowIncompatible, warnings: [] }
}

/** Persist the legacy plugin compatibility switch. Running plugins are not reevaluated; startup reads it.
 * @param profileDir Profile directory.
 * @param enabled Whether every plugin whose DSH requirements reject the running version may load.
 * @param acceptRisk Required true to turn the switch on, after the user accepts possible crashes or data loss.
 * @returns After the atomic write.
 * @throws When turning the switch on without consent.
 */
export async function setProfileLegacyPlugins(profileDir: string, enabled: boolean, acceptRisk: boolean): Promise<void> {
  if (enabled && !acceptRisk) {
    throw new Error('Incompatible plugins may cause crashes or data loss. To turn on legacy plugin compatibility, explicitly acknowledge the risk (acceptRisk: true).')
  }
  await mkdir(profileDir, { recursive: true })
  const filename = join(profileDir, PROFILE_LEGACY_PLUGINS_FILENAME)
  await writeFileAtomic(filename, JSON.stringify({ allowIncompatible: enabled }, undefined, 2) + '\n', { mode: 0o600 })
}

/** Read only the accepted exemptions of a profile.
 * @param profileDir Absolute profile directory.
 * @returns Exact package-name@version keys mapped to their allowed DSH versions.
 */
export function readProfileVersionExemptions(profileDir: string): Record<string, string[]> {
  return readExemptionFile(profileDir).exemptions
}

/** Persist one informed grant or revocation under the compatibility file's own lock.
 * @param profileDir Profile directory; no package manifest is created or modified.
 * @param packageVersion Exact manifest package-name@version.
 * @param runtimeVersion Exact DSH version; grants must name the current runtime, revocations may name historical ones.
 * @param enabled Whether to grant rather than revoke.
 * @param acceptRisk Required true for grants after explicit acknowledgement of possible crashes or data loss.
 * @returns After the atomic write. Existing plugin instances are not reloaded by this operation.
 * @throws For invalid identities, missing consent, a stale runtime, or a file the reader rejected,
 * which the user must repair by hand because rewriting it would discard their content.
 */
export async function setProfileVersionExemption(
  profileDir: string, packageVersion: string, runtimeVersion: string, enabled: boolean, acceptRisk: boolean,
): Promise<void> {
  validatePluginVersionExemption(packageVersion, runtimeVersion)
  if (enabled && !acceptRisk) {
    throw new Error('Incompatible plugins may cause crashes or data loss. To grant this exact-version exemption, explicitly acknowledge the risk with --accept-risk (acceptRisk: true).')
  }
  const current = getDshRuntimeVersion()
  if (enabled && runtimeVersion !== current) {
    throw new Error(`Cannot approve DSH ${runtimeVersion}: this application runs DSH ${current}. Use --dsh-version ${current}.`)
  }
  await mkdir(profileDir, { recursive: true })
  const filename = join(profileDir, PROFILE_COMPATIBILITY_FILENAME)
  await withFileLock(filename, async () => {
    const current = readExemptionFile(profileDir)
    if (!current.rewritable) {
      throw new Error(`${PROFILE_COMPATIBILITY_FILENAME} must be repaired before exemptions change:\n${current.warnings.join('\n')}`)
    }
    const exemptions = current.exemptions
    const versions = exemptions[packageVersion] ?? []
    if (enabled) exemptions[packageVersion] = [...new Set([...versions, runtimeVersion])]
    else {
      const retained = versions.filter(version => version !== runtimeVersion)
      if (retained.length) exemptions[packageVersion] = retained
      else Reflect.deleteProperty(exemptions, packageVersion)
    }
    await writeFileAtomic(filename, JSON.stringify(exemptions, undefined, 2) + '\n', { mode: 0o600 })
  })
}
