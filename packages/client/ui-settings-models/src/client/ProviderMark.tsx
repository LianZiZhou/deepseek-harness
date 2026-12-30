/** The tile that identifies a provider in the providers page: its vendor's logo, else its first letter. */

import type { CSSProperties, ReactNode } from 'react'
import { PROVIDER_LOGOS } from './provider-logos.ts'
import type { ProviderLogo } from './provider-logos.ts'
import type { ProviderDirectoryEntry } from './store.ts'
import css from './ProviderMark.module.css'

/** Logo names, longest first, so `google-vertex` is found before `google`. */
const LOGO_NAMES = (Object.keys(PROVIDER_LOGOS) as (keyof typeof PROVIDER_LOGOS)[]).toSorted((left, right) => right.length - left.length)

/**
 * The name a provider is shown under: the vendor's name while the route is still named by its key.
 * @param entry - the provider's directory row.
 * @returns the display name.
 */
export function providerName(entry: Pick<ProviderDirectoryEntry, 'provider' | 'displayName' | 'catalogName'>): string {
  return entry.displayName === entry.provider ? entry.catalogName ?? entry.displayName : entry.displayName
}

/** The logo of a shipped route, whose keys start with the vendor's name. */
function logoOf(entry: Pick<ProviderDirectoryEntry, 'provider' | 'declared'>): ProviderLogo | undefined {
  // A hand-declared route is somebody's own endpoint, whatever vendor its key starts with.
  const name = entry.declared === true ? undefined : LOGO_NAMES.find(candidate => entry.provider.startsWith(candidate))
  return name === undefined ? undefined : PROVIDER_LOGOS[name]
}

/**
 * Render a provider's tile. The name beside it identifies the provider, so the tile is decorative.
 * @param props.entry - the provider's directory row.
 * @param props.size - edge of the tile: 20 in a menu, 32 in a row, 40 on the provider's page.
 * @returns the tile.
 */
export function ProviderMark({ entry, size = 32 }: {
  entry: Pick<ProviderDirectoryEntry, 'provider' | 'displayName' | 'catalogName' | 'declared'>
  size?: 20 | 32 | 40
}): ReactNode {
  const logo = logoOf(entry)
  const image = logo === undefined ? undefined : `url("data:image/svg+xml,${encodeURIComponent(logo.svg)}")`
  return (
    <span className={css.tile} data-size={size} aria-hidden="true">
      {image === undefined
        ? <span className={css.letter}>{(Array.from(providerName(entry))[0] ?? '').toUpperCase()}</span>
        : <span className={css.logo} data-mono={logo?.mono === true || undefined} style={{ '--provider-logo': image } as CSSProperties} />}
    </span>
  )
}
