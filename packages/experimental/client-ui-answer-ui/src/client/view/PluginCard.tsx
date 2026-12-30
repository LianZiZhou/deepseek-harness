/** A plugin an interface refers to, drawn from the Plugins page's own facts. The program supplies only its name and a reason. */
import { useCallback } from 'react'
import { Button, PluginArtworkDefault, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { isPluginPackageName } from '@deepseek-ai/dsh-plugin-manager/grammar'
import type { HarnessFace } from '../harness.ts'
import type { NS } from '../locales.ts'
import { textOf, type Attributes } from './props.ts'
import { useSnapshot } from './use-snapshot.ts'
import css from './AnswerUi.module.css'

/**
 * Show one plugin. A package the Plugins page does not list is marked as unverified, and its button opens the install
 * dialog, where the user checks and installs it.
 * @param props - `name` and `reason` from the program, and access to the Plugins page.
 * @returns the card.
 */
export function PluginCard({ attributes, harness, t }: {
  readonly attributes: Attributes
  readonly harness: HarnessFace
  readonly t: PropsLocale<typeof NS>['t']
}) {
  const lists = useSnapshot(harness.lists)
  const name = textOf(attributes.name).trim()
  const reason = textOf(attributes.reason)
  const plugin = lists?.plugins.find(row => row.name === name)
  const open = useCallback((): void => {
    if (plugin === undefined) harness.reviewInstall(name)
    else harness.openPlugin(name)
  }, [harness, plugin, name])
  if (lists === undefined) return <p className={css.text} data-tone="muted">{t('harness.off')}</p>
  if (!isPluginPackageName(name)) return <p className={css.text} data-tone="muted">{t('plugin.invalid', { name })}</p>
  return <section className={css.plugin} aria-label={plugin?.title ?? name}>
    <span className={css.pluginIcon}><PluginArtworkDefault size={24} /></span>
    <div className={css.pluginMain}>
      <div className={css.pluginHead}>
        <span className={css.itemTitle}>{plugin?.title ?? name}</span>
        {plugin === undefined ? <Tag tone="warning">{t('plugin.unverified')}</Tag>
          : <Tag tone={plugin.enabled ? 'success' : 'neutral'}>{t(plugin.enabled ? 'plugin.enabled' : plugin.installed ? 'plugin.disabled' : 'plugin.available')}</Tag>}
      </div>
      {plugin !== undefined && plugin.description !== '' && <p>{plugin.description}</p>}
      {reason !== '' && <p>{t('plugin.reason', { reason })}</p>}
      {plugin === undefined && <p className={css.warning}>{t('plugin.caution')}</p>}
    </div>
    <Button size="sm" variant="outline" onClick={open}>{t(plugin === undefined ? 'plugin.review' : 'plugin.open')}</Button>
  </section>
}
