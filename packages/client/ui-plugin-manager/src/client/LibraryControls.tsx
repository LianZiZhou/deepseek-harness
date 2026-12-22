/** Small controls the library pages share: menus on a button, item icons, call charts, and server status text. */
import { useCallback, useState, type MouseEvent, type ReactNode } from 'react'
import type { CapabilityItemView, CapabilitySource, CapabilityUsage } from '@deepseek-ai/dsh-api-remotes/client'
import {
  Button, FishLogo, IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconCordisPluginOutlineRegular, IconEllipsisOutlineRegular,
  IconFolderOpenOutlineRegular, IconGlobeOutlineRegular, IconPackageAddOutlineRegular, IconTerminalOutlineRegular, Menu, Tooltip,
  type IconProps, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { UsageWindow } from './library-model.ts'
import css from './LibraryControls.module.css'

/** Translator of the library dictionary. */
export type LibraryTranslate = PropsLocale<'capabilityLibrary'>['t']

/** Open state of a menu anchored on one control. */
export interface MenuState {
  readonly open: boolean
  readonly toggle: () => void
  readonly close: () => void
  readonly select: (id: string) => void
}

/**
 * Keep the open state of a menu that closes on a choice.
 * @param onSelect - receives the chosen entry's id.
 * @returns the state and its transitions.
 */
export function useMenuState(onSelect: (id: string) => void): MenuState {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(state => !state) }, [])
  const close = useCallback(() => { setOpen(false) }, [])
  const select = useCallback((id: string) => {
    setOpen(false)
    onSelect(id)
  }, [onSelect])
  return { open, toggle, close, select }
}

/**
 * 资源库及资源选择器使用的筛选菜单。
 * @param props - 筛选名称、当前值、候选项与选择回调；`bare` 只显示当前值。
 * @returns 当前筛选按钮及其菜单。
 */
export function ChoiceMenu({ label, value, items, selected, onSelect, icon, bare = false }: {
  readonly label: string
  readonly value: string
  readonly items: readonly MenuEntry[]
  readonly selected?: string
  readonly onSelect: (id: string) => void
  readonly icon?: ReactNode
  readonly bare?: boolean
}): ReactNode {
  const menu = useMenuState(onSelect)
  const anchor = (
    <Button variant={bare ? 'ghost' : 'outline'} size="sm" className={css.choice} aria-haspopup="menu" aria-expanded={menu.open}
      aria-label={`${label}: ${value}`} icon={icon} onClick={menu.toggle}
    >
      {bare ? null : <span className={css.choiceLabel}>{label}</span>}
      <span className={css.choiceValue}>{value}</span>
      <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
    </Button>
  )
  return (
    <Menu open={menu.open} anchor={anchor} items={items} onSelect={menu.select} onClose={menu.close} portal autoFocus align="end"
      {...selected === undefined ? {} : { selectedIds: [selected] }} />
  )
}

/**
 * An icon button with a tooltip.
 * @param props - the accessible name, the icon, and the button's state and action.
 * @returns the button.
 */
export function IconButton({ label, children, onClick, disabled, expanded, active }: {
  readonly label: string
  readonly children: ReactNode
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void
  readonly disabled?: boolean
  /** Set for a button that opens a menu. */
  readonly expanded?: boolean
  readonly active?: boolean
}): ReactNode {
  return (
    <Tooltip label={label} side="bottom" delayMs={300} portal>
      <button type="button" className={css.iconButton} aria-label={label} disabled={disabled} data-active={active || undefined}
        {...expanded === undefined ? {} : { 'aria-haspopup': 'menu' as const, 'aria-expanded': expanded }} onClick={onClick}>
        {children}
      </button>
    </Tooltip>
  )
}

/**
 * An icon button that opens a menu of actions.
 * @param props - the button's name, its entries, and the choice callback.
 * @returns the button and its menu.
 */
export function ActionMenu({ label, items, disabled, onSelect, icon, active, selectedIds }: {
  readonly label: string
  readonly items: readonly MenuEntry[]
  readonly disabled?: boolean
  readonly onSelect: (id: string) => void
  readonly icon?: ReactNode
  readonly active?: boolean
  readonly selectedIds?: readonly string[]
}): ReactNode {
  const menu = useMenuState(onSelect)
  const anchor = (
    <IconButton label={label} expanded={menu.open} onClick={menu.toggle} {...disabled === undefined ? {} : { disabled }}
      {...active === undefined ? {} : { active }}>
      {icon ?? <IconEllipsisOutlineRegular size={16} aria-hidden="true" />}
    </IconButton>
  )
  return (
    <Menu open={menu.open} anchor={anchor} items={items} onSelect={menu.select} onClose={menu.close} portal autoFocus align="end"
      {...selectedIds === undefined ? {} : { selectedIds }} />
  )
}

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
