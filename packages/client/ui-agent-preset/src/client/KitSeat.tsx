/**
 * The scenario-kit picker on the new-task screen. Choosing a kit applies it to the blank Session at once, so the
 * first turn already runs under the kit's mode, prompt templates, and Skill and MCP server lists. The menu footer
 * sets or clears the project default that new tasks in the same Workspace start with.
 */

import { useCallback, useEffect, useState } from 'react'
import { IconChevronDownOutlineRegular, IconWarningOutlineRegular, Menu, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the ui-conversation SlotMap merge (the hero controls).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ScenarioKitDefaultLayer, ScenarioKitPreview, ScenarioKitReferent, ScenarioKitRow } from '@deepseek-ai/dsh-scenario-kits/types'
import type { KitSeatState } from './kit-store.ts'
import { en, type ScenarioKitKey } from './kit-locales.ts'
import { KitIcon } from './KitIcon.tsx'
import css from './KitSeat.module.css'

/** How long a refused apply stays on screen, matching the preset chips' refusal. */
const REFUSAL_HOLD_MS = 8000

/** Registration-side business face for the kit picker. */
export interface KitSeatInjected {
  hooks: {
    /** Picker state bound by the renderer as useKitSeat. */
    kitSeat: SnapshotStore<KitSeatState>
  }
  /** Read the Session's Workspace and the roster. */
  load: () => Promise<void>
  /** Apply a kit, or clear it with `null`. */
  select: (kit: string | null) => Promise<void>
  /** Set or clear the project default in one layer. */
  setDefault: (kit: string | null, layer: ScenarioKitDefaultLayer) => Promise<void>
  /** Clear the last refusal or the skipped fields once their banner has run. */
  clearError: () => void
}

/** Full component props. */
export type KitSeatProps =
  PropsRuntime<'conversation.hero.controls'>
  & PropsLocale<'settings.scenarioKit'>
  & InjectFace<KitSeatInjected>

/**
 * Localized names of the referents a kit is missing.
 * @param missing - the referents.
 * @param t - the dictionary.
 * @returns one phrase in the language's list punctuation.
 */
export function missingNames(
  missing: readonly ScenarioKitReferent[],
  t: (key: ScenarioKitKey, params?: Record<string, string>) => string,
): string {
  return missing.map(ref => t(`referent.${ref.kind}`, { name: ref.name })).join(t('listSeparator'))
}

/**
 * Describe a kit. The Office kit that the Web profile ships is described in the active language until someone rewrites
 * its description; every other text is the author's own.
 * @param row - the stored kit.
 * @param t - the dictionary.
 * @returns the description, or undefined without one.
 */
export function kitDescription(
  { kit, document }: Pick<ScenarioKitRow, 'kit' | 'document'>,
  t: (key: ScenarioKitKey, params?: Record<string, string>) => string,
): string | undefined {
  if (kit === 'office' && document.description === en['shipped.office']) return t('shipped.office')
  return document.description === '' ? undefined : document.description
}

/**
 * Say what a kit's references lack. Only a missing one stops a kit from applying; the rest describe the switch or the
 * trust the Library has recorded.
 * @param row - the kit as the Host expands it.
 * @param t - the dictionary.
 * @param missingKey - the wording for missing references where the text shows.
 * @returns the text, or undefined when nothing is wrong.
 */
export function kitWarnings(
  row: ScenarioKitPreview,
  t: (key: ScenarioKitKey, params?: Record<string, string>) => string,
  missingKey: 'seat.missing' | 'missingTitle',
): string | undefined {
  const warnings: string[] = []
  if (row.missing.length > 0) warnings.push(t(missingKey, { names: missingNames(row.missing, t) }))
  if (row.unavailable !== undefined) {
    warnings.push(t('modelGone', { names: row.unavailable.map(({ name }) => name).join(t('listSeparator')) }))
  }
  if (row.disabled !== undefined) warnings.push(t('disabled', { names: missingNames(row.disabled, t) }))
  if (row.untrusted !== undefined) warnings.push(t('untrusted', { names: row.untrusted.join(t('listSeparator')) }))
  return warnings.length === 0 ? undefined : warnings.join(' · ')
}

/** 说明套装的哪些项没有生效，以及原因。 */
function skippedText(
  skipped: KitSeatState['skipped'], t: (key: ScenarioKitKey, params?: Record<string, string>) => string,
): string {
  const items = skipped.map(({ field, reason }) => t(`seat.skipped.${reason}`, { field: t(`field.${field}`) }))
  return t('seat.skipped', { items: items.join(t('listSeparator')) })
}

/**
 * Render the kit picker of a blank Session.
 * @param props - composed slot props.
 * @returns the picker, or null without a blank Session or stored kits.
 */
export function KitSeat({ sessionId, useSessions, useKitSeat, load, select, setDefault, clearError, t }: KitSeatProps) {
  const [open, setOpen] = useState(false)
  const state = useKitSeat(value => value)
  // Two primitive reads, so an unrelated Session update re-renders nothing.
  const blank = useSessions(sessions => sessionId === undefined ? undefined : sessions.byId[sessionId]?.blank)
  const kit = useSessions((sessions) => {
    const record = sessionId === undefined ? undefined : sessions.byId[sessionId]?.projectionValues?.scenarioKit
    return record?.kit ?? null
  })

  const close = useCallback((): void => { setOpen(false) }, [])
  const choose = useCallback((id: string): void => {
    setOpen(false)
    if (id.startsWith('default:')) void setDefault(kit, id.slice('default:'.length) as ScenarioKitDefaultLayer)
    else if (id.startsWith('clear:')) void setDefault(null, id.slice('clear:'.length) as ScenarioKitDefaultLayer)
    else void select(id === '' ? null : id)
  }, [kit, select, setDefault])

  useEffect(() => { if (sessionId !== undefined) void load() }, [load, sessionId])

  if (blank !== true || state.status !== 'ready' || state.rows.length === 0) return null

  const current = state.rows.find(row => row.kit === kit)
  const label = current?.document.name ?? t('seat.none')
  const projectDefault = state.projectDefault
  const item = (name: string, description: string | undefined, warning?: string) => (
    <span className={css.item}>
      <span className={css.itemName}>{name}</span>
      {description === undefined ? null : <span className={css.itemDesc}>{description}</span>}
      {warning === undefined ? null : <span className={css.itemWarn}>{warning}</span>}
    </span>
  )
  const setFooter = current === undefined
    ? []
    : [
      { id: 'default:private', label: t('seat.makeDefaultPrivate') },
      { id: 'default:shared', label: t('seat.makeDefaultShared') },
    ]
  const clearFooter = projectDefault === undefined ? [] : [{ id: `clear:${projectDefault.layer}`, label: t('seat.clearDefault') }]
  const footer = state.workspaceId === undefined ? [] : [...setFooter, ...clearFooter]

  return (
    <>
      <Menu
        open={open}
        align="start"
        portal
        className={css.menuAnchor}
        anchor={(
          <button
            type="button"
            className={css.seat}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`${t('seat.label')}: ${label}`}
            title={t('seat.hint')}
            disabled={state.busy}
            onClick={() => { setOpen(value => !value) }}
          >
            <KitIcon icon={current?.document.icon} size={16} className={css.seatIcon} />
            <span className={css.seatLabel}>{label}</span>
            <IconChevronDownOutlineRegular size={14} className={css.chevron} />
          </button>
        )}
        selectedId={kit ?? ''}
        items={[
          { id: '', label: item(t('seat.none'), t('seat.noneHint')) },
          ...state.rows.map(row => ({
            id: row.kit,
            disabled: row.missing.length > 0,
            label: item(
              projectDefault?.kit === row.kit ? `${row.document.name} · ${t('seat.projectDefault')}` : row.document.name,
              kitDescription(row, t),
              kitWarnings(row, t, 'seat.missing'),
            ),
          })),
        ]}
        footer={footer}
        onSelect={choose}
        onClose={close}
      />
      {(state.error !== null || state.skipped.length > 0) && (
        <Toast
          text={state.error === null ? skippedText(state.skipped, t) : t('seat.failed', { message: state.error })}
          icon={<IconWarningOutlineRegular />}
          holdMs={REFUSAL_HOLD_MS}
          anchor={document.querySelector<HTMLElement>('[data-composer-card]')}
          onDone={clearError}
        />
      )}
    </>
  )
}
