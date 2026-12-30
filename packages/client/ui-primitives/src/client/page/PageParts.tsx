/**
 * The parts of a page that lists named entries and opens one page per entry: headings, the crumb back to the list,
 * titled cards of settings, the floating save bar, and the empty and loading states of the list.
 */
import { useCallback, useId, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button } from '../Button.tsx'
import { IconChevronLeftOutlineRegular, IconInfoOutlineRegular, IconPlusOutlineRegular } from '../icons/index.tsx'
import { Tag } from '../Tag.tsx'
import { Tooltip } from '../Tooltip.tsx'
import css from './PageParts.module.css'

/** Props of {@link PageHeading}. */
export interface PageHeadingProps {
  readonly title: ReactNode
  /** Number of listed entries; absent until it is known. */
  readonly count?: number | undefined
  /** One quiet line under the title, such as an id. */
  readonly meta?: ReactNode
  /** A mark before the title. */
  readonly icon?: ReactNode
  /** Actions at the end of the line, the primary one last. */
  readonly children?: ReactNode
}

/**
 * Render a page's title line. The title takes focus only from code, such as `usePageFocus`.
 * @param props - title, entry count, meta line, and actions.
 * @returns the header.
 */
export function PageHeading({ title, count, meta, icon, children }: PageHeadingProps): ReactNode {
  return (
    <header className={css.head}>
      {icon}
      <div className={css.headText}>
        <h2 className={css.title} tabIndex={-1} data-page-title="">
          <span className={css.titleText}>{title}</span>
          {count === undefined ? null : <span className={css.count}>{count}</span>}
        </h2>
        {meta === undefined ? null : <p className={css.meta}>{meta}</p>}
      </div>
      {children === undefined ? null : <div className={css.actions}>{children}</div>}
    </header>
  )
}

/**
 * Render the button that adds an entry: the primary action of a page's title line, as tall as the buttons in the
 * Plugins and Automations headers.
 * @param props.label - localized text.
 * @param props.disabled - whether no entry can be added now (default false).
 * @param props.onClick - starts the new entry.
 * @returns the button.
 */
export function PageCreateButton({ label, disabled = false, onClick }: {
  readonly label: string
  readonly disabled?: boolean
  readonly onClick: () => void
}): ReactNode {
  return (
    <Button variant="primary" className={css.create} icon={<IconPlusOutlineRegular size={14} />} disabled={disabled} onClick={onClick}>
      {label}
    </Button>
  )
}

/**
 * Render the link back to the page above.
 * @param props.label - the title of the page above.
 * @param props.onOpen - opens it.
 * @returns the button.
 */
export function PageCrumb({ label, onOpen }: { readonly label: string; readonly onOpen: () => void }): ReactNode {
  return (
    <button type="button" className={css.crumb} onClick={onOpen}>
      <IconChevronLeftOutlineRegular size={14} aria-hidden="true" />
      {label}
    </button>
  )
}

/** Props of {@link PageSection}. */
export interface PageSectionProps {
  /** Heading text, which also names the section. */
  readonly title: string
  readonly count?: number | undefined
  /** Text of the tooltip on the heading's info mark. */
  readonly hint?: string | undefined
  /** Controls at the end of the heading line. */
  readonly actions?: ReactNode
  /** The card's rows. */
  readonly children?: ReactNode
}

/**
 * Render a titled card of settings.
 * @param props - heading, hint, controls, and rows.
 * @returns the section.
 */
export function PageSection({ title, count, hint, actions, children }: PageSectionProps): ReactNode {
  return (
    <section className={css.section} aria-label={title}>
      <header className={css.sectionHead}>
        <h3 className={css.sectionTitle}>
          {title}
          {count === undefined ? null : <span className={css.count}>{count}</span>}
        </h3>
        {hint === undefined ? null : <HintMark label={title} text={hint} />}
        {actions === undefined ? null : <div className={css.actions}>{actions}</div>}
      </header>
      {children === undefined || children === null ? null : <PageCard>{children}</PageCard>}
    </section>
  )
}

/**
 * Render a card whose direct children are rows separated by hairlines.
 * @param props.children - the rows.
 * @returns the card.
 */
export function PageCard({ children }: { readonly children: ReactNode }): ReactNode {
  return <div className={css.card}>{children}</div>
}

/** Props of {@link PageField}. */
export interface PageFieldProps {
  readonly label: string
  /** Text of the tooltip on the label's info mark. */
  readonly hint?: string | undefined
  /** Why the value is refused. */
  readonly error?: string | undefined
  /** Set when the control is not one native field, so the row is a labelled group instead of a `label`. */
  readonly group?: boolean
  /** Put the control under the label at full width. */
  readonly stacked?: boolean
  /** Give the control only its own width, at the end of the line, as a switch needs. */
  readonly compact?: boolean
  readonly children: ReactNode
}

/**
 * Render one setting of a card: its label at the start and its control at the end.
 * @param props - label, hint, refusal, and the control.
 * @returns the row.
 */
export function PageField({ label, hint, error, group = false, stacked = false, compact = false, children }: PageFieldProps): ReactNode {
  const body = (
    <>
      <span className={css.fieldLabel}>
        {label}
        {hint === undefined ? null : <HintMark label={label} text={hint} />}
      </span>
      <span className={css.fieldControl}>
        {children}
        {error === undefined ? null : <span className={css.error} role="alert">{error}</span>}
      </span>
    </>
  )
  const className = clsx(css.field, stacked && css.stacked, compact && css.compact)
  // The info mark is a button, which a `label` would name instead of the control.
  return group || hint !== undefined
    ? <div className={className} role="group" aria-label={label}>{body}</div>
    : <label className={className}>{body}</label>
}

/**
 * Render a mark whose text shows on hover, keyboard focus, or a press.
 * @param props.label - what the text is about: the accessible name, and the visible text of a warning.
 * @param props.text - the text, which describes the mark to assistive technology.
 * @param props.warning - draw a warning tag that shows the label instead of the info glyph.
 * @returns the mark.
 */
export function HintMark({ label, text, warning = false }: {
  readonly label: string
  readonly text: string
  readonly warning?: boolean
}): ReactNode {
  const id = useId()
  return (
    <>
      <Tooltip label={text} side="top" maxWidth={280} portal openOnClick>
        <button type="button" className={css.info} aria-label={label} aria-describedby={id} data-labeled={warning || undefined}>
          {warning ? <Tag tone="warning">{label}</Tag> : <IconInfoOutlineRegular size={14} aria-hidden="true" />}
        </button>
      </Tooltip>
      <span id={id} className={css.hintText}>{text}</span>
    </>
  )
}

/** Props of {@link PageSaveBar}. */
export interface PageSaveBarProps {
  /** What is staged, or why it cannot be saved. */
  readonly status: string
  /** The Host's refusal of the last save. */
  readonly error?: string | undefined
  readonly cancelLabel: string
  readonly saveLabel: string
  /** Whether a save is in flight. */
  readonly busy: boolean
  /** Whether the staged values can be saved. */
  readonly saveDisabled: boolean
  readonly onCancel: () => void
  readonly onSave: () => void
}

/**
 * Render the bar that floats over the end of a page while it holds staged changes.
 * @param props - the status text and the two actions.
 * @returns the bar.
 */
export function PageSaveBar(props: PageSaveBarProps): ReactNode {
  const { busy, onCancel, onSave } = props
  // A running save keeps focus on the pressed button, which `disabled` would drop.
  const cancel = useCallback((): void => { if (!busy) onCancel() }, [busy, onCancel])
  const save = useCallback((): void => { if (!busy) onSave() }, [busy, onSave])
  return (
    <div className={css.saveBar}>
      <div className={css.saveBarText}>
        <span role="status">{props.status}</span>
        {props.error === undefined ? null : <span className={css.error} role="alert">{props.error}</span>}
      </div>
      <Button size="sm" variant="outline" aria-disabled={busy || undefined} onClick={cancel}>{props.cancelLabel}</Button>
      <Button size="sm" variant="primary" aria-disabled={busy || undefined} disabled={props.saveDisabled} onClick={save}>
        {props.saveLabel}
      </Button>
    </div>
  )
}

/** Props of {@link PageBlank}. */
export interface PageBlankProps {
  readonly icon?: ReactNode
  readonly title: string
  readonly hint?: string | undefined
  /** The one action that ends the state. */
  readonly children?: ReactNode
}

/**
 * Render the centered state of a page that has nothing to list or could not read it.
 * @param props - icon, title, hint, and action.
 * @returns the block.
 */
export function PageBlank({ icon, title, hint, children }: PageBlankProps): ReactNode {
  return (
    <div className={css.blank}>
      {icon === undefined ? null : <span className={css.blankIcon} aria-hidden="true">{icon}</span>}
      <p className={css.blankTitle}>{title}</p>
      {hint === undefined ? null : <p className={css.blankHint}>{hint}</p>}
      {children}
    </div>
  )
}

/**
 * Render placeholder rows of a list that is still loading.
 * @param props.label - localized loading text for assistive technology.
 * @param props.rows - number of rows.
 * @returns the placeholder card.
 */
export function PageRowsSkeleton({ label, rows = 3 }: { readonly label: string; readonly rows?: number }): ReactNode {
  return (
    <div className={css.rows} role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={css.skeletonRow} aria-hidden="true">
          <span className={css.skeletonName} />
          <span className={css.skeletonLine} />
        </div>
      ))}
    </div>
  )
}
