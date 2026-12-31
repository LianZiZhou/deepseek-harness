/** 提示词预设、技能和 MCP 服务器：每一项是否使用，以及由谁决定；给出正在编辑的层时可以修改。 */
import { useCallback, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  GlyphButton, IconChevronUpOutlineRegular, IconCloseOutlineRegular, IconCubeOutlineRegular, IconFolderCloseRegular, IconHubOutlineRegular,
  IconLayersOutlineRegular, IconPersonalizationOutlineRegular, IconPlusOutlineRegular, IconSettingsOutlineRegular, IconSkillOutlineRegular,
  IconSearchOutlineRegular, IconWarningOutlineRegular, Input, Menu, PageCard, Tooltip, useMenuState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CapabilityOverrides } from '@deepseek-ai/dsh-capability-library/types'
import type {
  DefaultsScope, DefaultsSource, DroppedPromptPreset, EditableScope, PreviewedCapability, PreviewedPromptPreset,
  PreviewedPromptPresetReason, PromptPresetDefaults, SessionDefaultsPreview, StackMode,
} from '@deepseek-ai/dsh-session-defaults/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { CAPABILITY_FIELDS, deciderOf, type CapabilityField } from './capabilities.ts'
import type { ServerProblem } from './capability-store.ts'
import { sourceName, type Choice, type Copy, type DefaultsCatalog } from './catalog.ts'
import { menuEntries, StackModeMenu, useChoiceSearch } from './ComposerParts.tsx'
import { LAYERS, scopeKey, sourceIcon, type Glyph } from './layers.ts'
import type { ItemNames } from './names.ts'
import css from './Parts.module.css'

/** 收起时每行最多显示的项数。 */
const SHOWN = 8
/** 多于这么多项时，展开的一行有搜索框。 */
const SEARCHED = 20

/** 正在编辑的层，以及修改它的回调。 */
export interface ResourceEditing {
  readonly scope: EditableScope
  /** 这一层自己带的提示词预设。 */
  readonly prompts: PromptPresetDefaults | undefined
  /** 这一层自己的开关；没有读到时为 undefined，这时不能改。 */
  readonly switches: CapabilityOverrides | undefined
  readonly writable: boolean
  readonly workspaceId: WorkspaceId | undefined
  /** 正在显示的是另一个工作区的结果；得到新的答复之前不能打开或关闭。 */
  readonly stale: boolean
  /** 生效的套装的来源。 */
  readonly kit: DefaultsSource | undefined
  /** 不会启动的项目服务器。 */
  readonly problems: ReadonlyMap<string, ServerProblem>
  /** 写入提示词预设；`undefined` 表示沿用。 */
  readonly onPrompts: (value: PromptPresetDefaults | undefined) => void
  /** 打开、关闭一项，或者用 `undefined` 恢复沿用。 */
  readonly onSwitch: (field: CapabilityField, name: string, value: 'on' | 'off' | undefined) => void
  readonly onJump: (scope: DefaultsScope) => void
}

/** 资源行的属性。 */
export interface ResourceRowsProps {
  readonly value: SessionDefaultsPreview
  readonly catalog: DefaultsCatalog
  readonly names: ItemNames
  /** 没有时只能查看。 */
  readonly editing?: ResourceEditing
  readonly t: Copy
}

/** 一项的来源：图标，以及悬停时的说明。 */
interface Origin {
  readonly icon: Glyph
  readonly text: string
  /** 给出它的层；没有对应的层时不能跳转。 */
  readonly scope?: DefaultsScope | undefined
  /** 由正在编辑的层自己给出。 */
  readonly own?: boolean
}

/**
 * 画三行资源；Host 没有给出的一类不画，正在编辑的层不能设的一类也不画。
 * @param props - 预览结果、目录、名称和正在编辑的层。
 * @returns 资源行。
 */
export function ResourceRows(props: ResourceRowsProps): ReactNode {
  const { editing, value: { capabilities, promptPresets } } = props
  const kinds = capabilities === undefined ? [] : (['skill', 'mcp'] as const).filter(kind =>
    editing === undefined || LAYERS[editing.scope.kind].fields.includes(CAPABILITY_FIELDS[kind]))
  if (kinds.length === 0 && promptPresets === undefined) return null
  return (
    <div className={css.resources}>
      <PageCard>
        {promptPresets !== undefined && <PromptRow {...props} prompts={promptPresets} />}
        {capabilities !== undefined && kinds.map(kind => (
          <CapabilityRow key={kind} {...props} kind={kind} items={capabilities.filter(item => item.kind === kind)} />
        ))}
      </PageCard>
    </div>
  )
}

function PromptRow({ prompts: { active, dropped }, catalog, names, editing, t }: ResourceRowsProps & {
  readonly prompts: NonNullable<SessionDefaultsPreview['promptPresets']>
}): ReactNode {
  const own = editing?.prompts
  const writable = editing?.writable === true
  const onPrompts = editing?.onPrompts
  const add = useCallback((id: string): void => {
    onPrompts?.({ mode: own?.mode ?? 'append', items: [...own?.items ?? [], id] })
  }, [onPrompts, own])
  const stack = useCallback((mode: StackMode): void => { if (own !== undefined) onPrompts?.({ ...own, mode }) }, [onPrompts, own])
  const nameOf = (id: string): string => names.promptPresets.get(id) ?? id
  const mine = (id: string): boolean => own?.items.includes(id) === true
  const removal = (id: string): (() => void) | undefined => !writable || own === undefined || !mine(id) ? undefined : () => {
    const items = own.items.filter(item => item !== id)
    editing.onPrompts(items.length === 0 ? undefined : { ...own, items })
  }
  const originOf = (preset: PreviewedPromptPreset): Origin => {
    const origin = reasonOf(preset, catalog, t)
    return mine(preset.id) && editing !== undefined
      ? { ...origin, icon: LAYERS[editing.scope.kind].icon, scope: editing.scope, own: true } : origin
  }
  const listed = new Set([...active, ...dropped].map(({ id }) => id))
  // 这一层带了、但 Host 没有用上的预设：已删除、已停用，或者还在等 Host 答复。
  const others = (own?.items ?? []).filter(id => !listed.has(id))
  const shared = { onJump: editing?.onJump, t }
  const chips = [
    ...active.map((preset, index) => (
      <Chip key={preset.id} lead={index + 1} text={nameOf(preset.id)} origin={originOf(preset)} onRemove={removal(preset.id)} {...shared} />
    )),
    ...others.map((id) => {
      const problem = names.served.promptPresets !== 'read' ? undefined
        : !names.promptPresets.has(id) ? t('prompts.missing') : names.disabledPresets.has(id) ? t('prompts.disabled') : undefined
      const layer = editing === undefined ? undefined
        : {
          icon: LAYERS[editing.scope.kind].icon, text: t('source.from', { layer: sourceName(editing, catalog, t) }), scope: editing.scope,
          own: true,
        }
      return (
        <Chip key={id} text={nameOf(id)} off={problem !== undefined} problem={problem} origin={layer} onRemove={removal(id)} {...shared} />
      )
    }),
    ...dropped.map((preset) => {
      const origin = originOf(preset)
      return (
        <Chip key={preset.id} off text={nameOf(preset.id)} onRemove={removal(preset.id)} {...shared}
          origin={{ ...origin, text: `${origin.text}${t('list.separator')}${t(`reason.${preset.cause}`)}` }} />
      )
    }),
  ]
  return (
    <ResourceRow icon={IconPersonalizationOutlineRegular} name={t('resource.prompts')} count={active.length} t={t}
      add={writable && (
        <AddPrompt choices={catalog.prompts?.choices.filter(({ id }) => !listed.has(id) && !mine(id)) ?? []} t={t} onAdd={add} />
      )}
      end={writable && own !== undefined && (
        <StackModeMenu value={own.mode} append="stack.combine" onChange={stack} t={t} />
      )}>
      {chips}
    </ResourceRow>
  )
}

function AddPrompt({ choices, onAdd, t }: {
  readonly choices: readonly Choice[]
  readonly onAdd: (id: string) => void
  readonly t: Copy
}): ReactNode {
  const menu = useMenuState(onAdd)
  const groups = useMemo(() => [{ id: 'presets', choices }], [choices])
  const found = useChoiceSearch(groups, true, t)
  const { reset } = found
  const { toggle } = menu
  const open = useCallback((): void => {
    reset()
    toggle()
  }, [reset, toggle])
  return (
    <Menu open={menu.open} portal autoFocus items={menuEntries(found.groups)} {...found.menu} onSelect={menu.select} onClose={menu.close}
      anchor={(
        <GlyphButton label={t('prompts.add')} expanded={menu.open} disabled={choices.length === 0} className={css.add} onClick={open}>
          <IconPlusOutlineRegular size={14} />
        </GlyphButton>
      )} />
  )
}

function CapabilityRow({ kind, items, value, catalog, names, editing, t }: ResourceRowsProps & {
  readonly kind: PreviewedCapability['kind']
  readonly items: readonly PreviewedCapability[]
}): ReactNode {
  const field = CAPABILITY_FIELDS[kind]
  const [all, setAll] = useState(false)
  const own = editing?.switches?.[field]
  const ranked = items.toSorted((left, right) => rankOf(left, own) - rankOf(right, own)).map(({ name }) => name)
  // 改动一项之后其余各项不换位置；换一层、换套装、展开或收起时才重新排。
  const orderKey = JSON.stringify([
    editing === undefined ? '' : scopeKey(editing.scope), editing?.workspaceId ?? '', editing?.stale === true, value.kit?.id ?? '', all,
  ])
  const [order, setOrder] = useState({ key: orderKey, names: ranked })
  if (order.key !== orderKey) setOrder({ key: orderKey, names: ranked })
  const places = new Map((order.key === orderKey ? order.names : ranked).map((name, index) => [name, index]))
  const sorted = items.toSorted((left, right) => (places.get(left.name) ?? places.size) - (places.get(right.name) ?? places.size))
  return (
    <ResourceRow icon={kind === 'skill' ? IconSkillOutlineRegular : IconHubOutlineRegular} name={t(`resource.${kind}`)} all={all} onAll={setAll}
      count={items.filter(({ enabled }) => enabled).length} searched={sorted.map(({ name }) => name)} t={t}>
      {sorted.map((item) => {
        const { enabled, name } = item
        const given = own?.[name]
        const writable = editing?.writable === true && !editing.stale && editing.switches !== undefined
        const problem = item.present
          ? kind === 'mcp' && item.scope === 'project' ? editing?.problems.get(name) : undefined
          : 'missing'
        const on = given === undefined ? enabled : given === 'on'
        const decided = decisionOf(item, catalog, names, t)
        const scope = editing === undefined ? undefined : deciderOf(item.decidedBy, editing.workspaceId, editing.kit)?.scope
        const isOwn = given !== undefined && editing !== undefined && scope !== undefined && item.decidedBy.by !== 'kit'
          && scopeKey(scope) === scopeKey(editing.scope)
        return (
          <Chip key={name} off={!enabled} text={name} t={t} onJump={editing?.onJump}
            origin={decided === undefined ? undefined : { ...decided, scope, own: isOwn }}
            problem={problem === undefined ? undefined : t(`item.${problem}`)}
            {...writable ? {
              onToggle: problem !== undefined && !on ? undefined : () => { editing.onSwitch(field, name, on ? 'off' : 'on') },
              locked: problem !== undefined && !on,
              switched: true,
            } : {}}
            {...writable && given !== undefined ? { resets: true, onRemove: () => { editing.onSwitch(field, name, undefined) } } : {}} />
        )
      })}
    </ResourceRow>
  )
}

function ResourceRow({ icon: Icon, name, count, children, add, end, searched, all: shownAll, onAll, t }: {
  readonly icon: Glyph
  readonly name: string
  readonly count: number
  readonly children: readonly ReactNode[]
  /** 排在各项之后的添加按钮。 */
  readonly add?: ReactNode
  /** 排在行尾的控件。 */
  readonly end?: ReactNode
  /** 与各项对应的名称；项数多时用来搜索。 */
  readonly searched?: readonly string[]
  readonly all?: boolean
  readonly onAll?: (all: boolean) => void
  readonly t: Copy
}): ReactNode {
  const [opened, setOpened] = useState(false)
  const [query, setQuery] = useState('')
  const all = shownAll ?? opened
  const search = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setQuery(event.currentTarget.value) }, [])
  const toggle = (): void => {
    setQuery('')
    const change = onAll ?? setOpened
    change(!all)
  }
  const index = useMemo(() => new TextSearchIndex(
    (searched ?? []).map((text, at) => ({ at, text })), ({ text }) => ({ fuzzy: [text] }),
  ), [searched])
  const searchable = all && searched !== undefined && searched.length > SEARCHED
  const found = searchable && query.trim() !== '' ? new Set(index.search(query).map(({ at }) => at)) : undefined
  const chips = found === undefined ? children : children.filter((_chip, at) => found.has(at))
  const rest = children.length - SHOWN
  const searchName = t('resource.search', { name })
  return (
    <div className={css.resource} role="group" aria-label={name}>
      <span className={css.resourceName}><Icon size={16} />{name}<span className={css.count}>{count}</span></span>
      <span className={css.chips}>
        {searchable && (
          <Input type="search" icon={<IconSearchOutlineRegular size={14} />} className={css.search as string} aria-label={searchName}
            placeholder={t('targets.search')} value={query} onChange={search} />
        )}
        {children.length === 0 && (add === undefined || add === false) && <span className={css.muted}>{t('resource.none')}</span>}
        {found?.size === 0 && <span className={css.muted}>{t('targets.searchEmpty')}</span>}
        {all ? chips : children.slice(0, SHOWN)}
        {rest > 0 && (
          <button type="button" className={css.more} aria-expanded={all}
            aria-label={t(all ? 'resource.less' : 'resource.more', { name, count: rest })} onClick={toggle}>
            {all ? <IconChevronUpOutlineRegular size={14} /> : `+${rest}`}
          </button>
        )}
        {add}
      </span>
      {end !== undefined && end !== false && <span className={css.rowEnd}>{end}</span>}
    </div>
  )
}

function Chip({
  lead, text, off = false, origin, problem, switched = false, locked = false, resets = false, onToggle, onRemove, onJump, t,
}: {
  /** 应用的次序。 */
  readonly lead?: number
  readonly text: string
  /** 不会使用。 */
  readonly off?: boolean
  readonly origin: Origin | undefined
  /** 不能使用的原因。 */
  readonly problem?: string | undefined
  /** 名称是一个开关。 */
  readonly switched?: boolean
  /** 开关现在不能打开。 */
  readonly locked?: boolean
  /** 去掉自己的值之后恢复沿用，而不是移除这一项。 */
  readonly resets?: boolean
  readonly onToggle?: (() => void) | undefined
  readonly onRemove?: (() => void) | undefined
  readonly onJump: ((scope: DefaultsScope) => void) | undefined
  readonly t: Copy
}): ReactNode {
  const toggle = useRef<HTMLButtonElement>(null)
  const Icon = origin?.icon
  const jump = origin?.scope
  const described = problem === undefined ? text : t('field.named', { field: text, value: problem })
  const removal = t(resets ? 'resource.inherit' : 'targets.remove', { name: text, layer: text })
  const label = switched
    ? (
      <button ref={toggle} type="button" role="switch" className={css.chipText} aria-checked={!off} aria-disabled={locked || undefined}
        aria-label={described} onClick={onToggle}>
        {text}
      </button>
    )
    : (
      <span className={css.chipText} {...problem === undefined ? {} : { tabIndex: 0, role: 'note', 'aria-label': described }}>
        {text}
      </span>
    )
  return (
    <span className={css.chip} data-off={off || undefined}>
      {lead !== undefined && <span className={css.lead}>{lead}</span>}
      {problem !== undefined && <span className={css.chipWarning}><IconWarningOutlineRegular size={12} /></span>}
      {problem === undefined ? label : <Tooltip label={problem} side="top" delayMs={300} portal>{label}</Tooltip>}
      {origin !== undefined && Icon !== undefined && (
        <Tooltip label={origin.text} side="top" delayMs={300} portal>
          {onJump === undefined || jump === undefined || jump.kind === 'default' || jump.kind === 'session'
            ? (
              <span className={css.chipMark} data-own={origin.own || undefined} role="img" tabIndex={0} aria-label={origin.text}>
                <Icon size={12} />
              </span>
            )
            : (
              <button type="button" className={css.chipMark} data-own={origin.own || undefined} aria-label={origin.text} onClick={() => { onJump(jump) }}>
                <Icon size={12} />
              </button>
            )}
        </Tooltip>
      )}
      {onRemove !== undefined && (
        <Tooltip label={t(resets ? 'resource.inheritHint' : 'resource.remove')} side="top" delayMs={300} portal>
          <button type="button" className={css.chipMark} aria-label={removal} onClick={() => {
            // 恢复沿用后按钮消失，焦点留在这一项的开关上。
            toggle.current?.focus({ preventScroll: true })
            onRemove()
          }}>
            <IconCloseOutlineRegular size={10} />
          </button>
        </Tooltip>
      )}
    </span>
  )
}

/** 提示词预设参与的原因；图标取最高的一层。 */
function reasonOf({ reasons }: PreviewedPromptPreset | DroppedPromptPreset, catalog: DefaultsCatalog, t: Copy): Origin {
  const textOf = (reason: PreviewedPromptPresetReason): string => reason.kind === 'layer'
    ? t('source.from', { layer: sourceName(reason, catalog, t) })
    : t(`reason.${reason.kind}`)
  const top = reasons.at(-1)
  const icons = { match: IconCubeOutlineRegular, default: IconSettingsOutlineRegular }
  return {
    icon: top?.kind === 'layer' ? sourceIcon(top) : icons[top?.kind ?? 'default'],
    text: reasons.map(textOf).join(t('list.separator')),
    ...top?.kind === 'layer' ? { scope: top.scope } : {},
  }
}

/** 决定一项能否使用的人；没有任何设置时没有来源。 */
function decisionOf({ decidedBy }: PreviewedCapability, catalog: DefaultsCatalog, names: ItemNames, t: Copy): Origin | undefined {
  switch (decidedBy.by) {
    case 'default': return undefined
    case 'kit': return { icon: IconLayersOutlineRegular, text: t('decided.kit', { kit: names.kits.get(decidedBy.kit) ?? decidedBy.kit }) }
    case 'library': return { icon: IconSettingsOutlineRegular, text: t('decided.library') }
    case 'group': {
      const group = catalog.groups.find(({ id }) => id === decidedBy.groupId)?.name ?? decidedBy.groupId
      return { icon: LAYERS.group.icon, text: t('decided.group', { group }) }
    }
    case 'project-file':
    case 'private':
    case 'shared': return { icon: IconFolderCloseRegular, text: t(`decided.${decidedBy.by}`) }
  }
}

/** 这一层自己设的排在最前，其次是套装和其他层决定的，然后是其余可用和不可用的。 */
function rankOf({ decidedBy: { by }, enabled, name }: PreviewedCapability, own: CapabilityOverrides[CapabilityField] | undefined): number {
  if (own?.[name] !== undefined) return 0
  if (by === 'kit') return 1
  if (by === 'group' || by === 'private' || by === 'shared') return 2
  return enabled ? 3 : 4
}
