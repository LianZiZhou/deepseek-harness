/** 聊天框预览。给出正在编辑的层时，点一个控件就修改那一层；否则只能查看。 */
import { useCallback, type ChangeEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconChevronDownOutlineRegular, IconEyeOutlineRegular, IconFolderOpenRegular, Menu, Tooltip, useMenuState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  DefaultsScope, EditableScope, ModelRoute, SessionDefaults, StackMode, StartText,
} from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { NO_KIT, modelChoices, routeId, routeOf, type Copy, type DefaultsCatalog } from './catalog.ts'
import { ComposerFrame, FieldMenu, menuEntries, PromptCount, StackModeMenu } from './ComposerParts.tsx'
import { FIELDS, type FieldPlace } from './fields.ts'
import { COMPOSER_FIELDS, LAYERS, sourceIcon, type LayerField, type MenuField } from './layers.ts'
import { appliedSource, type ComposerPreview, type PreviewContext, type ValueSource } from './preview.ts'
import { SourceMark } from './SourceMark.tsx'
import css from './Composer.module.css'

/** 指针或焦点所在的层或字段；对应的控件和单元格一起变亮。 */
export interface Highlight {
  readonly key?: string
  readonly field?: LayerField
}

/** 正在编辑的层。 */
export interface EditedLayer {
  readonly scope: EditableScope
  readonly key: string
  /** 这一层已设的值。 */
  readonly own: SessionDefaults
  readonly writable: boolean
  /** 写入这一层；`undefined` 表示沿用。 */
  readonly onChoose: (field: MenuField, id: string | undefined) => void
  readonly onStartText: (value: StartText | undefined) => void
}

/** 聊天框的属性。 */
export interface ComposerProps {
  readonly preview: ComposerPreview
  readonly catalog: DefaultsCatalog
  readonly context: PreviewContext
  /** 没有时只能查看。 */
  readonly editing?: EditedLayer | undefined
  readonly highlight?: Highlight
  readonly onHighlight?: (highlight: Highlight) => void
  /** 转到给出某个值的层；没有时来源只能查看。 */
  readonly onJump?: ((scope: DefaultsScope) => void) | undefined
  /** 换一个工作区预览；没有时不显示工作区。 */
  readonly onWorkspace?: ((id: WorkspaceId) => void) | undefined
  /** 换一个模型预览；`undefined` 表示跟随预设的模型。没有时不能换。 */
  readonly onRoute?: ((route: ModelRoute | undefined) => void) | undefined
  /** 会话使用的提示词预设的数量；没有时不显示。 */
  readonly prompts?: number | undefined
  /** 排在会话模式后面的控件；有时上方排成多行。 */
  readonly children?: ReactNode
  readonly t: Copy
}

const FOLLOW = ':follow'
const EDITED_AS_MENU: readonly MenuField[] = [...COMPOSER_FIELDS.filter(field => FIELDS[field].place !== 'text'), 'kit']
const NO_HIGHLIGHT: Highlight = {}
const ignore = (): void => {}

/**
 * 画聊天框预览。
 * @param props - 预览内容、正在编辑的层和回调。
 * @returns 聊天框。
 */
export function Composer(props: ComposerProps): ReactNode {
  const { catalog, children, editing, onRoute, onWorkspace, prompts, t } = props
  const controls = (place: FieldPlace): ReactNode => EDITED_AS_MENU
    .filter(field => FIELDS[field].place === place && (field !== 'kit' || catalog.kits !== undefined))
    .map(field => <FieldControl key={field} field={field} {...props} />)
  return (
    <ComposerFrame rows={children !== undefined} text={<OpeningText {...props} />} start={controls('start')} end={controls('end')} above={(
      <>
        {onWorkspace !== undefined && editing?.scope.kind !== 'workspace' && <WorkspacePicker {...props} onWorkspace={onWorkspace} />}
        {controls('above')}
        {prompts !== undefined && <PromptCount count={prompts} t={t} />}
        {onRoute !== undefined && <RoutePicker {...props} onRoute={onRoute} />}
        {children}
      </>
    )} />
  )
}

/** 一个字段的控件和来源标记。 */
function FieldControl({
  field, preview, catalog, editing, highlight = NO_HIGHLIGHT, onHighlight = ignore, onJump, t,
}: ComposerProps & { readonly field: MenuField }): ReactNode {
  const spec = FIELDS[field]
  const sources = preview.sources[field]
  const actual = preview.actual[field]
  const shown = actual ?? appliedSource(sources) ?? (field === 'kit' ? spec.nameOf(NO_KIT, catalog, preview.route) : undefined)
  const choices = spec.choices(catalog, preview.route)
  const choose = useCallback((id: string | undefined): void => { editing?.onChoose(field, id) }, [editing, field])
  // 模型没有可选的强度时，聊天框里也没有这个控件。
  if (shown === undefined && choices.every(group => group.choices.length === 0)) return null
  return (
    <span className={css.seat} data-field={field} data-lit={isLit(sources, highlight) || undefined}
      onPointerEnter={() => { onHighlight({ field }) }} onPointerLeave={() => { onHighlight({}) }}
      onFocus={() => { onHighlight({ field }) }} onBlur={() => { onHighlight({}) }}>
      <FieldMenu field={field} shown={shown} choices={choices} selected={editing === undefined ? undefined : spec.idOf(editing.own)}
        inherited={sources.findLast(({ key }) => key !== editing?.key)?.text ?? ''}
        disabled={editing?.writable !== true || !LAYERS[editing.scope.kind].fields.includes(field)}
        onChoose={choose} t={t} />
      {actual === undefined && <SourceMark label={t(`label.${field}`)} sources={sources} editing={editing?.key} onJump={onJump} t={t} />}
    </span>
  )
}

function WorkspacePicker({ catalog, context, editing, onWorkspace, t }: ComposerProps & {
  readonly onWorkspace: (id: WorkspaceId) => void
}): ReactNode {
  const menu = useMenuState((id) => {
    const found = catalog.workspaces.find(workspace => workspace.id === id)
    /* v8 ignore next -- 菜单只列出目录里的工作区。 */
    if (found !== undefined) onWorkspace(found.id)
  })
  const current = catalog.workspaces.find(({ id }) => id === context.workspaceId)
  if (current === undefined) return null
  // 编辑分组时，只有它的成员会用到这一层。
  const group = editing?.scope.kind === 'group' ? editing.scope.groupId : undefined
  const members = catalog.groups.find(({ id }) => id === group)?.workspaceIds
  const listed = catalog.workspaces.filter(({ id }) => members?.includes(id) ?? true)
  return (
    <Menu open={menu.open} portal autoFocus selectedId={current.id} onSelect={menu.select} onClose={menu.close}
      items={listed.map(({ id, name }) => ({ id, label: name, icon: <IconFolderOpenRegular size={16} /> }))}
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

function RoutePicker({ catalog, context, preview, onRoute, t }: ComposerProps & {
  readonly onRoute: (route: ModelRoute | undefined) => void
}): ReactNode {
  const menu = useMenuState((id) => { onRoute(id === FOLLOW ? undefined : routeOf(id)) })
  const assumed = context.route === undefined ? undefined : preview.actual.model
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

/** 开场文字里的一段；没有 `source` 的一段是可以改写的输入框。 */
interface Segment {
  readonly key: string
  readonly rank: number
  readonly source: ValueSource | undefined
}

/** 开场文字：各层的文字按次序一行行显示，正在编辑的层那一段可以直接改写。 */
function OpeningText({ preview, editing, highlight = NO_HIGHLIGHT, onHighlight = ignore, onJump, t }: ComposerProps): ReactNode {
  const sources = preview.sources.startText
  const ranks = new Map(preview.rows.map(({ kind }, index) => [kind as DefaultsScope['kind'], -index]))
  // 用户在会话里自己选的套装高于全部的层；套装的文字紧接在选择它的层之前。
  const rank = ({ scope, via }: ValueSource): number => (ranks.get(scope.kind) ?? 1) - (via === undefined ? 0 : 0.5)
  const writes = editing?.writable === true
  const editedRank = editing === undefined ? 0 : ranks.get(editing.scope.kind) as number
  const shown = sources.filter(({ key, effect, text }) => text !== '' && (key === editing?.key ? !writes : effect === 'applied'))
  const segments: readonly Segment[] = [
    ...shown.map((source): Segment => ({ key: source.key, rank: rank(source), source })),
    ...writes ? [{ key: editing.key, rank: editedRank, source: undefined }] : [],
  ].sort((left, right) => left.rank - right.rank)
  return (
    <div className={css.draft} data-lit={isLit(sources, highlight) || undefined}
      onPointerEnter={() => { onHighlight({ field: 'startText' }) }} onPointerLeave={() => { onHighlight({}) }}
      onFocus={() => { onHighlight({ field: 'startText' }) }} onBlur={() => { onHighlight({}) }}>
      {segments.length === 0 && <span className={css.placeholder}>{t('composer.placeholder')}</span>}
      {segments.map(({ key, source }) => (
        <div key={key} className={css.segment} data-own={key === editing?.key || undefined}>
          {source === undefined
            ? editing !== undefined && (
              <EditedText editing={editing} mine={sources.find(other => other.key === key)}
                lower={sources.some(other => rank(other) < editedRank)} onJump={onJump} t={t} />
            )
            : (
              <>
                <span className={css.segmentText} data-effect={source.effect}>{source.text}</span>
                <SegmentMark source={source} own={key === editing?.key} onJump={onJump} t={t} />
              </>
            )}
        </div>
      ))}
    </div>
  )
}

/** 正在编辑的层写的那一段。 */
function EditedText({ editing, mine, lower, onJump, t }: Pick<ComposerProps, 'onJump' | 't'> & {
  readonly editing: EditedLayer
  readonly mine: ValueSource | undefined
  /** 更低的层是否也有文字。 */
  readonly lower: boolean
}): ReactNode {
  const { own: { startText }, onStartText } = editing
  return (
    <>
      <StartTextArea value={startText} effect={mine?.effect} onChange={onStartText} t={t} />
      {(lower || startText?.mode === 'replace') && <StartTextMode value={startText} onChange={onStartText} t={t} />}
      {mine !== undefined && <SegmentMark source={mine} own onJump={onJump} t={t} />}
    </>
  )
}

/**
 * 画改写开场文字的输入框；叠加方式下清空文字就是沿用。
 * @param props.value - 已写的文字。
 * @param props.effect - 文字被盖住时带删除线。
 * @param props.disabled - 不能改时为 true。
 * @param props.onChange - 写入新的文字；`undefined` 表示沿用。
 * @param props.t - 文案。
 * @returns 输入框。
 */
export function StartTextArea({ value, effect, disabled = false, onChange, t }: {
  readonly value: StartText | undefined
  readonly effect?: ValueSource['effect'] | undefined
  readonly disabled?: boolean
  readonly onChange: (value: StartText | undefined) => void
  readonly t: Copy
}): ReactNode {
  const { mode = 'append', text = '' } = value ?? {}
  const write = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => {
    onChange(startTextOf(mode, event.target.value))
  }, [mode, onChange])
  return (
    <textarea className={css.area} rows={text.split('\n').length} aria-label={t('label.startText')} disabled={disabled}
      placeholder={t(mode === 'replace' ? 'startText.cleared' : 'startText.placeholder')} data-effect={effect} value={text} onChange={write} />
  )
}

/**
 * 画开场文字的叠加方式。
 * @param props.value - 已写的文字。
 * @param props.disabled - 不能改时为 true。
 * @param props.onChange - 写入新的方式；叠加空文字就是沿用，写入 `undefined`。
 * @param props.t - 文案。
 * @returns 图标按钮和菜单。
 */
export function StartTextMode({ value, disabled = false, onChange, t }: {
  readonly value: StartText | undefined
  readonly disabled?: boolean
  readonly onChange: (value: StartText | undefined) => void
  readonly t: Copy
}): ReactNode {
  const stack = useCallback((next: StackMode): void => { onChange(startTextOf(next, value?.text ?? '')) }, [onChange, value])
  return <StackModeMenu value={value?.mode ?? 'append'} disabled={disabled} onChange={stack} t={t} />
}

function startTextOf(mode: StackMode, text: string): StartText | undefined {
  return text === '' && mode === 'append' ? undefined : { mode, text }
}

function SegmentMark({ source, own, onJump, t }: Pick<ComposerProps, 'onJump' | 't'> & {
  readonly source: ValueSource
  readonly own: boolean
}): ReactNode {
  const { layer, scope } = source
  const Icon = sourceIcon(source)
  const origin = t('source.from', { layer })
  const label = t('field.named', { field: t('label.startText'), value: origin })
  return (
    <Tooltip label={origin} side="top" delayMs={300} portal>
      {onJump === undefined
        ? <span className={css.mark} data-still="" data-own={own || undefined} role="img" tabIndex={0} aria-label={label}><Icon size={14} /></span>
        : (
          <button type="button" className={css.mark} data-own={own || undefined} aria-label={label} onClick={() => { onJump(scope) }}>
            <Icon size={14} />
          </button>
        )}
    </Tooltip>
  )
}

function isLit(sources: readonly ValueSource[], { key }: Highlight): boolean {
  return key !== undefined && sources.some(source => source.layerKey === key)
}
