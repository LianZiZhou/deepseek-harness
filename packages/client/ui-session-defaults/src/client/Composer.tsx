/** 聊天框预览，同时是编辑器：点一个控件就修改正在编辑的那一层。 */
import { useCallback, type ChangeEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  ActionMenu, IconArchiveOffOutlineRegular, IconChevronDownOutlineRegular, IconEyeOutlineRegular, IconFilesDiffOutlineRegular,
  IconFolderOpenRegular, IconPlusOutlineRegular, IconSendOutlineRegular, IconWarningOutlineRegular, IconWrapLinesOutlineRegular,
  Menu, Tooltip, useMenuState, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { DEFAULTS_FIELDS } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { DefaultsField, DefaultsScope, ModelRoute, SessionDefaults, StackMode, StartText } from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { routeId, routeOf, modelChoices, type ChoiceGroup, type Copy, type DefaultsCatalog } from './catalog.ts'
import { FIELDS, type FieldPlace } from './fields.ts'
import { LAYERS } from './layers.ts'
import { appliedSource, type ComposerPreview, type PreviewContext, type ValueSource } from './preview.ts'
import { SourceMark, TraceLabel } from './SourceMark.tsx'
import css from './Composer.module.css'

/** 指针或焦点所在的层或字段；对应的控件和单元格一起变亮。 */
export interface Highlight {
  readonly key?: string
  readonly field?: DefaultsField
}

/** 聊天框的属性。 */
export interface ComposerProps {
  readonly preview: ComposerPreview
  readonly catalog: DefaultsCatalog
  readonly context: PreviewContext
  /** 正在编辑的层、它的标识和它已设的值。 */
  readonly editing: DefaultsScope
  readonly editingKey: string
  readonly own: SessionDefaults
  readonly writable: boolean
  readonly highlight: Highlight
  readonly onHighlight: (highlight: Highlight) => void
  /** 写入正在编辑的层；`undefined` 表示沿用。 */
  readonly onChoose: (field: DefaultsField, id: string | undefined) => void
  readonly onStartText: (value: StartText | undefined) => void
  readonly onJump: (scope: DefaultsScope) => void
  readonly onWorkspace: (id: WorkspaceId) => void
  /** 换一个模型预览；`undefined` 表示跟随预设的模型。 */
  readonly onRoute: (route: ModelRoute | undefined) => void
  readonly t: Copy
}

const INHERIT = ':inherit'
const FOLLOW = ':follow'
const EDITED_AS_MENU = DEFAULTS_FIELDS.filter(field => FIELDS[field].place !== 'text')

/**
 * 画聊天框预览。
 * @param props - 预览内容、正在编辑的层和回调。
 * @returns 聊天框。
 */
export function Composer(props: ComposerProps): ReactNode {
  const { editing } = props
  const controls = (place: FieldPlace): ReactNode => EDITED_AS_MENU
    .filter(field => FIELDS[field].place === place)
    .map(field => <FieldControl key={field} field={field} {...props} />)
  return (
    <div className={css.stage}>
      <div className={css.above}>
        {editing.kind === 'workspace' ? null : <WorkspacePicker {...props} />}
        {controls('above')}
        <RoutePicker {...props} />
      </div>
      <div className={css.card}>
        <OpeningText {...props} />
        <div className={css.toolbar}>
          <div className={css.start}>
            <span className={css.round} aria-hidden="true"><IconPlusOutlineRegular size={16} /></span>
            {controls('start')}
          </div>
          <div className={css.end}>
            {controls('end')}
            <span className={css.round} aria-hidden="true"><IconSendOutlineRegular size={16} /></span>
          </div>
        </div>
      </div>
    </div>
  )
}

/** 一个字段的控件和来源标记。 */
function FieldControl({
  field, preview, catalog, editing, editingKey, own, writable, highlight, onHighlight, onChoose, onJump, t,
}: ComposerProps & { readonly field: DefaultsField }): ReactNode {
  const spec = FIELDS[field]
  const sources = preview.sources[field]
  const assumed = field === 'model' ? preview.assumed : undefined
  const shown = assumed ?? appliedSource(sources)
  const choices = spec.choices(catalog, preview.route)
  const mine = spec.idOf(own)
  const menu = useMenuState((id) => { onChoose(field, id === INHERIT ? undefined : id) })
  // 模型没有可选的强度时，聊天框里也没有这个控件。
  if (shown === undefined && choices.every(group => group.choices.length === 0)) return null
  const label = t(`label.${field}`)
  const Icon = shown?.icon ?? spec.icon
  const text = shown === undefined ? t(`field.${field}`) : shown.text
  const inherited = sources.findLast(({ key }) => key !== editingKey)
  const items: MenuEntry[] = [
    { id: INHERIT, icon: <IconWrapLinesOutlineRegular size={16} />, label: <TraceLabel name={t('inherit')} value={inherited?.text ?? ''} /> },
    { type: 'separator', id: 'inherit-end' },
    ...menuEntries(choices),
  ]
  return (
    <span className={css.seat} data-field={field} data-lit={isLit(sources, highlight) || undefined}
      onPointerEnter={() => { onHighlight({ field }) }} onPointerLeave={() => { onHighlight({}) }}
      onFocus={() => { onHighlight({ field }) }} onBlur={() => { onHighlight({}) }}>
      <Menu open={menu.open} portal autoFocus items={items} selectedIds={[mine ?? INHERIT]} onSelect={menu.select} onClose={menu.close}
        anchor={(
          <button type="button" className={css.trigger} disabled={!writable || !LAYERS[editing.kind].fields.includes(field)}
            aria-haspopup="menu" aria-expanded={menu.open} aria-label={t('field.named', { field: label, value: valueLabel(shown, text, t) })} onClick={menu.toggle}>
            {spec.glyph && <span className={css.glyph}><Icon size={16} /></span>}
            {shown?.usable === false && <span className={css.warning}><IconWarningOutlineRegular size={14} /></span>}
            <span className={css.text} data-unset={shown === undefined || undefined}
              data-gone={shown?.usable === false || undefined}>{text}</span>
            {spec.chevron && <span className={css.chevron}><IconChevronDownOutlineRegular size={14} /></span>}
          </button>
        )} />
      {assumed === undefined && <SourceMark field={field} sources={sources} editing={editingKey} onJump={onJump} t={t} />}
    </span>
  )
}

function WorkspacePicker({ catalog, context, onWorkspace, t }: ComposerProps): ReactNode {
  const menu = useMenuState((id) => {
    const found = catalog.workspaces.find(workspace => workspace.id === id)
    /* v8 ignore next -- 菜单只列出目录里的工作区。 */
    if (found !== undefined) onWorkspace(found.id)
  })
  const current = catalog.workspaces.find(({ id }) => id === context.workspaceId)
  if (current === undefined) return null
  return (
    <Menu open={menu.open} portal autoFocus selectedId={current.id} onSelect={menu.select} onClose={menu.close}
      items={catalog.workspaces.map(({ id, name }) => ({ id, label: name, icon: <IconFolderOpenRegular size={16} /> }))}
      anchor={(
        <button type="button" className={clsx(css.trigger, css.workspace)} aria-haspopup="menu" aria-expanded={menu.open}
          aria-label={t('preview.workspace', { name: current.name })} onClick={menu.toggle}>
          <span className={css.glyph}><IconFolderOpenRegular size={16} /></span>
          <span className={css.text}>{current.name}</span>
          <span className={css.chevron}><IconChevronDownOutlineRegular size={14} /></span>
        </button>
      )} />
  )
}

function RoutePicker({ catalog, context, preview, onRoute, t }: ComposerProps): ReactNode {
  const menu = useMenuState((id) => { onRoute(id === FOLLOW ? undefined : routeOf(id)) })
  const { assumed } = preview
  const name = t('preview.model')
  return (
    <span className={css.eye} data-on={assumed !== undefined || undefined}>
      <Menu open={menu.open} portal autoFocus align="end" onSelect={menu.select} onClose={menu.close}
        selectedId={context.route === undefined ? FOLLOW : routeId(context.route)}
        items={[
          { type: 'label', id: 'assume', text: t('preview.assume') },
          { id: FOLLOW, label: t('preview.follow') },
          { type: 'separator', id: 'follow-end' },
          ...menuEntries(modelChoices(catalog)),
        ]}
        anchor={(
          <Tooltip label={name} side="top" delayMs={300} portal disabled={menu.open}>
            <button type="button" className={css.trigger} aria-haspopup="menu" aria-expanded={menu.open}
              aria-label={assumed === undefined ? name : t('field.named', { field: name, value: assumed.text })} onClick={menu.toggle}>
              <span className={css.glyph}><IconEyeOutlineRegular size={16} /></span>
              {assumed !== undefined && <span className={css.text}>{assumed.text}</span>}
            </button>
          </Tooltip>
        )} />
    </span>
  )
}

/** 开场文字：各层的文字按次序一行行显示，正在编辑的层那一段可以直接改写。 */
function OpeningText({
  preview, editing, editingKey, own, writable, highlight, onHighlight, onStartText, onJump, t,
}: ComposerProps): ReactNode {
  const sources = preview.sources.startText
  const ranks = new Map(preview.rows.map(({ kind }, index) => [kind, -index]))
  const rank = (scope: DefaultsScope): number => ranks.get(scope.kind) as number
  const shown = sources.filter(({ key, effect, text }) => key !== editingKey && effect === 'applied' && text !== '')
  const lower = sources.some(({ scope }) => rank(scope) < rank(editing))
  const segments = [
    ...shown.map(source => ({ key: source.key, scope: source.scope, source })),
    ...writable ? [{ key: editingKey, scope: editing, source: undefined }] : sources.filter(({ key, text }) => key === editingKey && text !== '')
      .map(source => ({ key: source.key, scope: source.scope, source })),
  ].sort((left, right) => rank(left.scope) - rank(right.scope))
  const { startText } = own
  const mode = startText?.mode ?? 'append'
  const write = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => {
    const text = event.target.value
    onStartText(text === '' && mode === 'append' ? undefined : { mode, text })
  }, [mode, onStartText])
  const stack = useCallback((next: StackMode): void => {
    const text = startText?.text ?? ''
    onStartText(text === '' && next === 'append' ? undefined : { mode: next, text })
  }, [onStartText, startText])
  const mine = sources.find(({ key }) => key === editingKey)
  const placeholder = mode === 'replace' ? t('startText.cleared') : t('startText.placeholder')
  return (
    <div className={css.draft} data-lit={isLit(sources, highlight) || undefined}
      onPointerEnter={() => { onHighlight({ field: 'startText' }) }} onPointerLeave={() => { onHighlight({}) }}
      onFocus={() => { onHighlight({ field: 'startText' }) }} onBlur={() => { onHighlight({}) }}>
      {segments.length === 0 && <span className={css.placeholder}>{t('composer.placeholder')}</span>}
      {segments.map(({ key, scope, source }) => (
        <div key={key} className={css.segment} data-own={key === editingKey || undefined}>
          {source === undefined
            ? (
              <textarea className={css.area} rows={(startText?.text ?? '').split('\n').length} aria-label={t('label.startText')}
                placeholder={placeholder}
                data-effect={mine?.effect} value={startText?.text ?? ''} onChange={write} />
            )
            : <span className={css.segmentText} data-effect={source.effect}>{source.text}</span>}
          {source === undefined && (lower || mode === 'replace') && <StackModeMenu value={mode} onChange={stack} t={t} />}
          {(source !== undefined || startText !== undefined) && (
            <SegmentMark scope={scope} own={key === editingKey} source={source ?? mine} onJump={onJump} t={t} />
          )}
        </div>
      ))}
    </div>
  )
}

function SegmentMark({ scope, own, source, onJump, t }: {
  readonly scope: DefaultsScope
  readonly own: boolean
  readonly source: ValueSource | undefined
  readonly onJump: (scope: DefaultsScope) => void
  readonly t: Copy
}): ReactNode {
  /* v8 ignore next -- 已设的文字必然有对应的来源。 */
  if (source === undefined) return null
  const Icon = LAYERS[scope.kind].icon
  const origin = t('source.from', { layer: source.layer })
  return (
    <Tooltip label={origin} side="top" delayMs={300} portal>
      <button type="button" className={css.mark} data-own={own || undefined}
        aria-label={t('field.named', { field: t('label.startText'), value: origin })} onClick={() => { onJump(scope) }}>
        <Icon size={14} />
      </button>
    </Tooltip>
  )
}

function StackModeMenu({ value, onChange, t }: {
  readonly value: StackMode
  readonly onChange: (value: StackMode) => void
  readonly t: Copy
}): ReactNode {
  const choose = useCallback((id: string): void => { onChange(id === 'replace' ? 'replace' : 'append') }, [onChange])
  const Icon = STACK_ICONS[value]
  return (
    <ActionMenu label={t(`stack.${value}`)} selectedIds={[value]} onSelect={choose} className={css.stackMode} icon={<Icon size={14} />}
      items={(['append', 'replace'] as const).map((mode) => {
        const ModeIcon = STACK_ICONS[mode]
        return { id: mode, label: t(`stack.${mode}`), icon: <ModeIcon size={16} /> }
      })} />
  )
}

const STACK_ICONS = { append: IconFilesDiffOutlineRegular, replace: IconArchiveOffOutlineRegular } as const

/**
 * 把分组的选项写成菜单项。
 * @param groups - 分组的选项。
 * @returns 菜单项；有标题的组前面加标题。
 */
export function menuEntries(groups: readonly ChoiceGroup[]): readonly MenuEntry[] {
  return groups.flatMap(({ id, label, choices }): MenuEntry[] => [
    ...label === undefined ? [] : [{ type: 'label' as const, id: `group:${id}`, text: label }],
    ...choices.map(({ icon: Icon, badge, ...choice }): MenuEntry => ({
      id: choice.id,
      disabled: choice.disabled === true,
      ...Icon === undefined ? {} : { icon: <Icon /> },
      label: badge === undefined
        ? choice.label
        : <span className={css.badged}>{choice.label}<span className={css.badge}>{badge}</span></span>,
    })),
  ])
}

function valueLabel(shown: { readonly usable: boolean } | undefined, text: string, t: Copy): string {
  if (shown === undefined) return t('inherit')
  return shown.usable ? text : t('value.unusable', { value: text })
}

function isLit(sources: readonly ValueSource[], { key }: Highlight): boolean {
  return key !== undefined && sources.some(source => source.key === key)
}
