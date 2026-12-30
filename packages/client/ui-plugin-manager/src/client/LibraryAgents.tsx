/** Skills and MCP servers that other agents on this computer keep, grouped by agent, with the actions that add them. */
import { useCallback, useEffect, useMemo, type ReactNode } from 'react'
import type { AgentMcpServer, SkillProbeItem } from '@deepseek-ai/dsh-api-remotes/client'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { LibraryIcon } from './LibraryControls.tsx'
import type { LibraryDetailProps } from './LibraryDetail.tsx'
import { installable } from './library-install.ts'
import css from './LibraryList.module.css'

/** Group values by a key, keeping their order. */
function byAgent<Value>(values: readonly Value[], agentOf: (value: Value) => string): readonly (readonly [string, readonly Value[]])[] {
  const groups = new Map<string, Value[]>()
  for (const value of values) {
    const agent = agentOf(value)
    const group = groups.get(agent)
    if (group === undefined) groups.set(agent, [value])
    else group.push(value)
  }
  return [...groups]
}

/**
 * List what other agents hold for one kind, reading it each time the part opens.
 * @param props - the page props.
 * @returns the groups.
 */
export function AgentsPart(props: LibraryDetailProps): ReactNode {
  const { kind, readAgents, t } = props
  const read = props.useCatalog(state => kind === 'skill' ? state.agentSkills : state.agentServers)
  const listed = props.useLibrary(state => state.items)
  useEffect(() => { readAgents(kind) }, [readAgents, kind, listed])
  const again = useCallback((): void => { readAgents(kind) }, [readAgents, kind])
  if (read.status === 'error') {
    return <p className={css.empty} role="alert">{read.message}<Button variant="outline" size="sm" onClick={again}>{t('retry')}</Button></p>
  }
  if (read.status !== 'ready') return <p className={css.empty} role="status">{t('agents.reading')}</p>
  return kind === 'skill' ? <AgentSkills {...props} /> : <AgentServers {...props} />
}

function AgentSkills({ useCatalog, adoptSkills, t }: LibraryDetailProps): ReactNode {
  const read = useCatalog(state => state.agentSkills)
  const adopting = useCatalog(state => state.adopting)
  const groups = useMemo(() => read.status === 'ready' ? byAgent(read.value.skills, skill => skill.agent ?? '') : [], [read])
  if (groups.length === 0) return <p className={css.empty}>{t('agents.noSkills')}</p>
  return (
    <div className={css.sections}>
      <p className={css.lead}>{t('agents.skillHint')}</p>
      {groups.map(([agent, skills]) => (
        <AgentSkillGroup key={agent} agent={agent} skills={skills} disabled={adopting} adoptSkills={adoptSkills} t={t} />
      ))}
    </div>
  )
}

function AgentSkillGroup({ agent, skills, disabled, adoptSkills, t }: Pick<LibraryDetailProps, 'adoptSkills' | 't'> & {
  readonly agent: string
  readonly skills: readonly SkillProbeItem[]
  readonly disabled: boolean
}): ReactNode {
  const free = skills.filter(skill => installable(skill) && skill.existing === undefined)
  const all = useCallback((): void => { adoptSkills(free.map(skill => skill.path)) }, [adoptSkills, free])
  return (
    <section className={css.card} data-library-agent={agent}>
      <AgentHead agent={agent} count={skills.length} addable={free.length} disabled={disabled} onAll={all} t={t} />
      <ul className={css.rows}>
        {skills.map(skill => <AgentSkillRow key={skill.path} skill={skill} disabled={disabled} adoptSkills={adoptSkills} t={t} />)}
      </ul>
    </section>
  )
}

function AgentHead({ agent, count, addable, disabled, onAll, t }: Pick<LibraryDetailProps, 't'> & {
  readonly agent: string
  readonly count: number
  readonly addable: number
  readonly disabled: boolean
  readonly onAll: () => void
}): ReactNode {
  return (
    <div className={css.groupHead}>
      <span className={css.agentName}>{agent}</span>
      <span className={css.groupCount}>{count}</span>
      <span className={css.headSpring} />
      {addable > 1 ? <Button variant="outline" size="sm" disabled={disabled} onClick={onAll}>{t('agents.addAll', { count: String(addable) })}</Button> : null}
    </div>
  )
}

function AgentSkillRow({ skill, disabled, adoptSkills, t }: Pick<LibraryDetailProps, 'adoptSkills' | 't'> & {
  readonly skill: SkillProbeItem
  readonly disabled: boolean
}): ReactNode {
  const add = useCallback((): void => { adoptSkills([skill.path]) }, [adoptSkills, skill.path])
  return (
    <li className={css.row} data-agent-item={skill.name}>
      <span className={css.rowMain}>
        <span className={css.name}>{skill.name}</span>
        <span className={css.itemDescription}>{skill.description}</span>
      </span>
      {skill.problem !== undefined ? <Tag tone="warning">{t(`install.${skill.problem}`)}</Tag>
        : skill.existing !== undefined ? <Tag tone="quiet">{t('agents.taken')}</Tag>
          : <Button variant="outline" size="sm" disabled={disabled} onClick={add}>{t('agents.add')}</Button>}
    </li>
  )
}

function AgentServers({ useCatalog, useLibrary, adoptServers, t }: LibraryDetailProps): ReactNode {
  const read = useCatalog(state => state.agentServers)
  const adopting = useCatalog(state => state.adopting)
  const editable = useLibrary(state => state.configured?.available === true)
  const groups = useMemo(() => read.status === 'ready' ? byAgent(read.value.servers, server => server.agent) : [], [read])
  const unreadable = read.status === 'ready' ? read.value.unreadable : []
  return (
    <div className={css.sections}>
      {groups.length === 0 ? <p className={css.empty}>{t('agents.noServers')}</p> : <p className={css.lead}>{t('agents.serverHint')}</p>}
      {unreadable.map(({ agent, path }) => <p key={path} className={css.alert}>{t('agents.unreadable', { agent, path })}</p>)}
      {groups.map(([agent, servers]) => (
        <AgentServerGroup key={agent} agent={agent} servers={servers} disabled={adopting || !editable} adoptServers={adoptServers} t={t} />
      ))}
    </div>
  )
}

function AgentServerGroup({ agent, servers, disabled, adoptServers, t }: Pick<LibraryDetailProps, 'adoptServers' | 't'> & {
  readonly agent: string
  readonly servers: readonly AgentMcpServer[]
  readonly disabled: boolean
}): ReactNode {
  const free = servers.filter(server => server.unsupported !== true && server.existing === undefined)
  const all = useCallback((): void => { adoptServers(free) }, [adoptServers, free])
  return (
    <section className={css.card} data-library-agent={agent}>
      <AgentHead agent={agent} count={servers.length} addable={free.length} disabled={disabled} onAll={all} t={t} />
      <ul className={css.rows}>
        {servers.map(server => <AgentServerRow key={server.name} server={server} disabled={disabled} adoptServers={adoptServers} t={t} />)}
      </ul>
    </section>
  )
}

function AgentServerRow({ server, disabled, adoptServers, t }: Pick<LibraryDetailProps, 'adoptServers' | 't'> & {
  readonly server: AgentMcpServer
  readonly disabled: boolean
}): ReactNode {
  const add = useCallback((): void => { adoptServers([server]) }, [adoptServers, server])
  const { existing } = server
  return (
    <li className={css.server} data-agent-item={server.name}>
      <div className={css.serverRow}>
        <LibraryIcon src={undefined} source={server.transport === 'stdio' ? 'command' : 'url'} size={32} />
        <span className={css.rowMain}>
          <span className={css.name}>{server.name}</span>
          <span className={css.endpoint}>{server.endpoint}</span>
        </span>
        {server.unsupported === true ? <Tag tone="warning">{t('agents.unsupported')}</Tag>
          : existing !== undefined ? <Tag tone="quiet">{existing.same ? t('agents.present', { name: existing.name }) : t('agents.taken')}</Tag>
            : <Button variant="outline" size="sm" disabled={disabled} onClick={add}>{t('agents.add')}</Button>}
      </div>
    </li>
  )
}
