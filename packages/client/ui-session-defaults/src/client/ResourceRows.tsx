/** 最终结果里的提示词预设、技能和 MCP 服务器：每一项是否使用，以及由谁决定。 */
import { useCallback, useState, type ReactNode } from 'react'
import {
  IconChevronUpOutlineRegular, IconCubeOutlineRegular, IconFolderCloseRegular, IconHubOutlineRegular, IconLayersOutlineRegular,
  IconPersonalizationOutlineRegular, IconSettingsOutlineRegular, IconSkillOutlineRegular, PageCard, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  DroppedPromptPreset, PreviewedCapability, PreviewedPromptPreset, PreviewedPromptPresetReason, SessionDefaultsPreview,
} from '@deepseek-ai/dsh-session-defaults/types'
import { sourceName, type Copy, type DefaultsCatalog } from './catalog.ts'
import { sourceIcon, type Glyph } from './layers.ts'
import type { ItemNames } from './names.ts'
import css from './Parts.module.css'

/** 收起时每行最多显示的项数。 */
const SHOWN = 8

/** 资源行的属性。 */
export interface ResourceRowsProps {
  readonly value: SessionDefaultsPreview
  readonly catalog: DefaultsCatalog
  readonly names: ItemNames
  readonly t: Copy
}

/** 一项的来源：图标，以及悬停时的说明。 */
interface Origin {
  readonly icon: Glyph
  readonly text: string
}

/**
 * 画三行资源；Host 没有给出的一类不画。
 * @param props - 预览结果、目录和名称。
 * @returns 资源行。
 */
export function ResourceRows({ value, catalog, names, t }: ResourceRowsProps): ReactNode {
  const { capabilities, promptPresets } = value
  if (capabilities === undefined && promptPresets === undefined) return null
  const presetName = (id: string): string => names.promptPresets.get(id) ?? id
  const kitName = (id: string): string => names.kits.get(id) ?? id
  return (
    <div className={css.resources}>
      <PageCard>
        {promptPresets !== undefined && (
          <ResourceRow icon={IconPersonalizationOutlineRegular} name={t('resource.prompts')} count={promptPresets.active.length} t={t}>
            {promptPresets.active.map((preset, index) => (
              <Chip key={preset.id} lead={index + 1} text={presetName(preset.id)} origin={reasonOf(preset, catalog, t)} />
            ))}
            {promptPresets.dropped.map(preset => (
              <Chip key={preset.id} off text={presetName(preset.id)} origin={droppedOrigin(preset, catalog, t)} />
            ))}
          </ResourceRow>
        )}
        {capabilities !== undefined && (['skill', 'mcp'] as const).map((kind) => {
          const items = capabilities.filter(item => item.kind === kind).toSorted((left, right) => rankOf(left) - rankOf(right))
          return (
            <ResourceRow key={kind} icon={kind === 'skill' ? IconSkillOutlineRegular : IconHubOutlineRegular} name={t(`resource.${kind}`)}
              count={items.filter(({ enabled }) => enabled).length} t={t}>
              {items.map(item => (
                <Chip key={item.name} off={!item.enabled} text={item.name} origin={decisionOf(item, kitName, t)} />
              ))}
            </ResourceRow>
          )
        })}
      </PageCard>
    </div>
  )
}

function ResourceRow({ icon: Icon, name, count, children, t }: {
  readonly icon: Glyph
  readonly name: string
  readonly count: number
  readonly children: ReactNode
  readonly t: Copy
}): ReactNode {
  const [all, setAll] = useState(false)
  const toggle = useCallback((): void => { setAll(value => !value) }, [])
  const chips = [children].flat(2)
  const rest = chips.length - SHOWN
  return (
    <div className={css.resource}>
      <span className={css.resourceName}><Icon size={16} />{name}<span className={css.count}>{count}</span></span>
      {chips.length === 0
        ? <span className={css.muted}>{t('resource.none')}</span>
        : (
          <span className={css.chips}>
            {all ? chips : chips.slice(0, SHOWN)}
            {rest > 0 && (
              <button type="button" className={css.more} aria-expanded={all}
                aria-label={t(all ? 'resource.less' : 'resource.more', { name, count: rest })} onClick={toggle}>
                {all ? <IconChevronUpOutlineRegular size={14} /> : `+${rest}`}
              </button>
            )}
          </span>
        )}
    </div>
  )
}

function Chip({ lead, text, off = false, origin }: {
  /** 应用的次序。 */
  readonly lead?: number
  readonly text: string
  /** 不会使用。 */
  readonly off?: boolean
  readonly origin: Origin | undefined
}): ReactNode {
  const Icon = origin?.icon
  return (
    <span className={css.chip} data-off={off || undefined}>
      {lead !== undefined && <span className={css.lead}>{lead}</span>}
      <span className={css.chipText}>{text}</span>
      {origin !== undefined && Icon !== undefined && (
        <Tooltip label={origin.text} side="top" delayMs={300} portal>
          <span className={css.chipMark} role="img" tabIndex={0} aria-label={origin.text}><Icon size={12} /></span>
        </Tooltip>
      )}
    </span>
  )
}

/** 提示词预设参与的原因；图标取最高的一层。 */
function reasonOf({ reasons }: PreviewedPromptPreset, catalog: DefaultsCatalog, t: Copy): Origin {
  const textOf = (reason: PreviewedPromptPresetReason): string => reason.kind === 'layer'
    ? t('source.from', { layer: sourceName(reason, catalog, t) })
    : t(`reason.${reason.kind}`)
  const top = reasons.at(-1)
  const icons = { match: IconCubeOutlineRegular, default: IconSettingsOutlineRegular }
  return {
    icon: top?.kind === 'layer' ? sourceIcon(top) : icons[top?.kind ?? 'default'],
    text: reasons.map(textOf).join(t('list.separator')),
  }
}

function droppedOrigin(preset: DroppedPromptPreset, catalog: DefaultsCatalog, t: Copy): Origin {
  const { icon, text } = reasonOf(preset, catalog, t)
  return { icon, text: `${text}${t('list.separator')}${t(`reason.${preset.cause}`)}` }
}

/** 决定一项能否使用的人；没有任何设置时没有来源。 */
function decisionOf({ decidedBy }: PreviewedCapability, kitName: (id: string) => string, t: Copy): Origin | undefined {
  switch (decidedBy.by) {
    case 'default': return undefined
    case 'kit': return { icon: IconLayersOutlineRegular, text: t('decided.kit', { kit: kitName(decidedBy.kit) }) }
    case 'library': return { icon: IconSettingsOutlineRegular, text: t('decided.library') }
    case 'project-file':
    case 'private':
    case 'shared': return { icon: IconFolderCloseRegular, text: t(`decided.${decidedBy.by}`) }
  }
}

/** 套装决定的排在最前，其次是工作区决定的，然后是其余可用和不可用的。 */
function rankOf({ decidedBy: { by }, enabled }: PreviewedCapability): number {
  if (by === 'kit') return 0
  if (by === 'private' || by === 'shared') return 1
  return enabled ? 2 : 3
}
