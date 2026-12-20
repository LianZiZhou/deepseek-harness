/** Select the update source embedded in Desktop packages. */
import type { DesktopAutoUpdateConfig, DesktopAutoUpdateEnvironment } from '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs'

/** Select the installed app's distribution, retaining implicit test configurations with an explicit origin. */
export function resolveDesktopPackageDeployment(env: NodeJS.ProcessEnv): 'fork' | DesktopAutoUpdateEnvironment

/** Generic feed sealed into an application; `useMultipleRangeRequest: false` requests single-range differential downloads. */
export type DesktopPackageFeed = Pick<DesktopAutoUpdateConfig, 'publicUrl' | 'channel'> & { readonly useMultipleRangeRequest?: false }

/** Resolve the generic feed sealed into an update-enabled application. */
export function resolveDesktopPackageFeed(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, arch: string):
  DesktopPackageFeed
export function resolveDesktopPackageFeed(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, arch: string, unsigned: boolean):
  DesktopPackageFeed | undefined
