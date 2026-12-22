/** Small displays the library pages share: item icons, call charts, and server status text. */
import { useState, type ReactNode } from 'react'
import type { CapabilityItemView, CapabilitySource, CapabilityUsage } from '@deepseek-ai/dsh-api-remotes/client'
import {
  FishLogo, IconBranchOutlineRegular, IconCordisPluginOutlineRegular, IconFolderOpenOutlineRegular, IconGlobeOutlineRegular,
  IconPackageAddOutlineRegular, IconTerminalOutlineRegular, type IconProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { UsageWindow } from './library-model.ts'
import css from './LibraryControls.module.css'

/** Translator of the library dictionary. */
export type LibraryTranslate = PropsLocale<'capabilityLibrary'>['t']

/** What a tile without an image stands for: a kind of origin, or DSH itself. */
export type LibraryIconKind = CapabilitySource['kind'] | 'bundled'

const SOURCE_ICONS: Readonly<Record<LibraryIconKind, (props: IconProps) => ReactNode>> = {
  bundled: FishLogo,
  git: IconBranchOutlineRegular,
  npm: IconPackageAddOutlineRegular,
  url: IconGlobeOutlineRegular,
  command: IconTerminalOutlineRegular,
  directory: IconFolderOpenOutlineRegular,
  provider: IconCordisPluginOutlineRegular,
  unknown: IconFolderOpenOutlineRegular,
}

/**
 * A square image with a fallback icon for an origin, shown while there is no image or it cannot load.
 * @param props - the image, the origin whose icon stands in, and the edge length.
 * @returns the decorative tile.
 */
export function LibraryIcon({ src, source, size = 28 }: {
  readonly src: string | undefined
  readonly source: LibraryIconKind
  readonly size?: number
}): ReactNode {
  const [failed, setFailed] = useState<string>()
  const Fallback = SOURCE_ICONS[source]
  return (
    <span className={css.tile} style={{ width: size, height: size }} aria-hidden="true">
      {src === undefined || src === failed
        ? <Fallback size={Math.round(size * 0.5)} />
        : (
          <img className={css.image} src={src} width={size} height={size} alt="" loading="lazy" referrerPolicy="no-referrer"
            onError={() => { setFailed(src) }} />
        )}
    </span>
  )
}

/** Buckets of each window: the last hours or days, the current one last. */
const WINDOW_BUCKETS = { day: 24, week: 7, month: 30 } as const

/**
 * The calls in each hour or day of a window as bars; nothing without a recorded call in it.
 * @param props - the item's recorded calls, the window, the chart's accessible text, and whether it is the large chart.
 * @returns the chart.
 */
export function UsageBars({ usage, window, label, large = false }: {
  readonly usage: CapabilityUsage | undefined
  readonly window: UsageWindow
  readonly label: string
  readonly large?: boolean
}): ReactNode {
  const series = (window === 'day' ? usage?.hours : usage?.days)?.slice(-WINDOW_BUCKETS[window]) ?? []
  const most = Math.max(0, ...series)
  if (most === 0) return null
  return (
    <span className={css.bars} data-large={large || undefined} role="img" aria-label={label} title={label}>
      {series.map((calls, at) => (
        <span key={at} className={css.bar} data-empty={calls === 0 || undefined} style={{ height: `${String(Math.max(8, Math.round(calls / most * 100)))}%` }} />
      ))}
    </span>
  )
}

/** Connection states as the page groups them. */
export type ServerCondition = 'on' | 'pending' | 'failed' | 'credentials' | 'signIn' | 'off'

/**
 * Group a connection state the way rows show it.
 * @param state - the manager's state; undefined while no manager reported one.
 * @returns the condition.
 */
export function serverCondition(state: CapabilityItemView['mcpStatus']): ServerCondition {
  switch (state) {
    case 'connected': return 'on'
    case 'connecting':
    case 'reconnecting': return 'pending'
    case 'failed': return 'failed'
    case 'waiting-credentials': return 'credentials'
    case 'waiting-authorization': return 'signIn'
    default: return 'off'
  }
}
