/** The public catalogs: Skills on skills.sh and MCP servers from the shipped lists and the MCP Registry, as cards to add. */
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import type { McpCatalogEntry, McpCatalogInput, SkillCatalogEntry } from '@deepseek-ai/dsh-api-remotes/client'
import {
  Button, IconCheckCircleOutlineRegular, IconDownloadOutlineRegular, IconSearchOutlineRegular, Input, Modal, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { validateDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { ChoiceMenu, LibraryIcon } from './LibraryControls.tsx'
import type { LibraryDetailProps } from './LibraryDetail.tsx'
import { catalogDraft } from './library-catalog.ts'
import css from './LibraryDiscover.module.css'
import dialogCss from './LibraryDialog.module.css'

/** Cards each page adds. */
const PAGE = 48
/** Names a repository card lists. */
const NAMES_SHOWN = 8

type CatalogSort = 'recommended' | 'installs' | 'name'
const SORTS: readonly CatalogSort[] = ['recommended', 'installs', 'name']

/** Skills of one repository that the catalog lists. */
interface Repository {
  readonly source: string
  readonly skills: readonly SkillCatalogEntry[]
  readonly installs: number
  readonly official: boolean
}

const COMPACT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

/** Join the catalog's Skills by repository, keeping the order in which repositories first appear. */
function repositoriesOf(skills: readonly SkillCatalogEntry[], sort: CatalogSort): readonly Repository[] {
  const groups = new Map<string, SkillCatalogEntry[]>()
  for (const skill of skills) {
    const group = groups.get(skill.source)
    if (group === undefined) groups.set(skill.source, [skill])
    else group.push(skill)
  }
  const repositories = [...groups].map(([source, entries]) => ({
    source, skills: entries,
    installs: entries.reduce((sum, entry) => sum + (entry.installs ?? 0), 0),
    official: entries.some(entry => entry.official),
  }))
  if (sort === 'installs') return repositories.sort((left, right) => right.installs - left.installs)
  return sort === 'name' ? repositories.sort((left, right) => left.source.localeCompare(right.source)) : repositories
}

/**
 * The catalog of one kind, listing popular entries until the user searches.
 * @param props - the page props.
 * @returns the search field, the cards, and the installation dialog of an MCP server.
 */
export function DiscoverPart(props: LibraryDetailProps): ReactNode {
  const { kind, t, searchCatalog } = props
  const results = props.useCatalog(state => kind === 'skill' ? state.skills : state.servers)
  const [sort, setSort] = useState<CatalogSort>('recommended')
  const [pages, setPages] = useState(1)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (results.status === 'idle') searchCatalog(kind, '') }, [results.status, searchCatalog, kind])
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setPages(1)
    searchCatalog(kind, event.target.value)
  }, [searchCatalog, kind])
  const choose = useCallback((id: string): void => { setSort(SORTS.find(entry => entry === id) ?? 'recommended') }, [])
  const more = useCallback((): void => { setPages(count => count + 1) }, [])
  const retry = useCallback((): void => { searchCatalog(kind, results.query) }, [searchCatalog, kind, results.query])
  const sorts: MenuEntry[] = SORTS.map(id => ({ id, label: t(`discover.${id}`) }))
  const placeholder = t(kind === 'skill' ? 'discover.searchSkills' : 'discover.searchServers')
  const empty = results.status === 'ready' && results.entries.length === 0
  return (
    <div className={css.root} aria-busy={results.status === 'loading' || undefined}>
      <div className={css.toolbar}>
        <Input ref={input} type="search" icon={<IconSearchOutlineRegular size={14} />} className={css.search as string} aria-label={placeholder}
          placeholder={placeholder} value={results.query} onChange={change} />
        {kind === 'skill' ? <ChoiceMenu bare label={t('sort.label')} value={t(`discover.${sort}`)} items={sorts} selected={sort} onSelect={choose} /> : null}
      </div>
      {results.failure === undefined ? null : (
        <p className={css.alert} role="alert">
          {t('discover.failed', { reason: results.failure })}
          <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
        </p>
      )}
      {results.entries.length === 0 && results.status !== 'ready' ? <CardSkeleton label={t('loading')} /> : null}
      {empty && results.failure === undefined ? <p className={css.empty}>{t('discover.empty')}</p> : null}
      {kind === 'skill' ? <SkillCards {...props} sort={sort} limit={pages * PAGE} onMore={more} /> : <ServerCards {...props} limit={pages * PAGE} onMore={more} />}
      {results.entries.length === 0 ? null : <p className={css.origin}>{t(kind === 'skill' ? 'discover.skillOrigin' : 'discover.serverOrigin')}</p>}
    </div>
  )
}

function CardSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <ul className={css.cards} role="status" aria-label={label}>
      {Array.from({ length: 8 }, (_, index) => <li key={index} className={css.card} data-placeholder="" aria-hidden="true" />)}
    </ul>
  )
}

function More({ hidden, onMore, t }: { readonly hidden: number; readonly onMore: () => void; readonly t: LibraryDetailProps['t'] }): ReactNode {
  if (hidden <= 0) return null
  return <Button variant="outline" className={css.more} onClick={onMore}>{t('discover.more', { count: String(hidden) })}</Button>
}

function SkillCards(props: LibraryDetailProps & {
  readonly sort: CatalogSort
  readonly limit: number
  readonly onMore: () => void
}): ReactNode {
  const { sort, limit, onMore, describeSkills, t } = props
  const entries = props.useCatalog(state => state.skills.entries)
  const repositories = useMemo(() => repositoriesOf(entries, sort), [entries, sort])
  const shown = useMemo(() => repositories.slice(0, limit), [repositories, limit])
  const single = useMemo(() => shown.flatMap(({ skills }) => skills.length === 1 ? skills.map(skill => skill.id) : []), [shown])
  useEffect(() => { if (single.length > 0) describeSkills(single) }, [describeSkills, single])
  const items = props.useLibrary(state => state.items)
  const installed = useMemo(() => new Set(items.flatMap(({ kind, name, source }) => (
    kind === 'skill' && source.kind === 'git' && source.repository !== undefined ? [`${source.repository.toLowerCase()}/${name}`] : []
  ))), [items])
  if (shown.length === 0) return null
  return (
    <>
      <ul className={css.cards}>
        {shown.map(repository => <RepositoryCard key={repository.source} {...props} repository={repository} installed={installed} />)}
      </ul>
      <More hidden={repositories.length - shown.length} onMore={onMore} t={t} />
    </>
  )
}

function RepositoryCard({
  repository, installed, useCatalog, useInstall, useLibrary, installCatalogSkill, openInstall, t,
}: LibraryDetailProps & {
  readonly repository: Repository
  readonly installed: ReadonlySet<string>
}): ReactNode {
  const { source, skills, installs, official } = repository
  const [first] = skills
  const only = skills.length === 1 ? first : undefined
  const summary = useCatalog(state => only === undefined ? undefined : state.summaries[only.id])
  const working = useInstall(state => only !== undefined && state.direct.includes(only.id))
  const remoteIcons = useLibrary(state => state.remoteIcons)
  const has = (skill: SkillCatalogEntry): boolean => installed.has(`github.com/${source}/${skill.name}`.toLowerCase())
  const owned = skills.filter(has).length
  const add = useCallback((): void => {
    if (only === undefined) openInstall(source)
    else installCatalogSkill(only)
  }, [only, openInstall, source, installCatalogSkill])
  return (
    <li className={css.card} data-catalog-entry={only?.id ?? source}>
      <CardHead title={only?.name ?? source} subtitle={only === undefined ? t('discover.skillCount', { count: String(skills.length) }) : source}
        icon={remoteIcons ? `https://github.com/${source.split('/')[0] ?? ''}.png?size=96` : undefined} fallback="git" official={official} t={t}
        href={only === undefined ? `https://github.com/${source}` : `https://skills.sh/${only.id}`} />
      <p className={css.text}>{only === undefined ? skills.slice(0, NAMES_SHOWN).map(skill => skill.name).join(', ') : summary ?? ''}</p>
      <div className={css.foot}>
        <span className={css.fact} title={t('discover.installsHint')}>
          {installs === 0 ? null : <><IconDownloadOutlineRegular size={12} aria-hidden="true" />{COMPACT.format(installs)}</>}
        </span>
        {only !== undefined && owned > 0 ? <Added label={t('discover.added')} /> : (
          <>
            {owned === 0 ? null : <Added label={t('discover.addedCount', { count: String(owned) })} />}
            <Button variant="outline" size="sm" disabled={working} aria-label={`${t('discover.add')} ${only?.name ?? source}`} onClick={add}>
              {working ? t('discover.adding') : only === undefined ? t('discover.choose') : t('discover.add')}
            </Button>
          </>
        )}
      </div>
    </li>
  )
}

function Added({ label }: { readonly label: string }): ReactNode {
  return <span className={css.added}><IconCheckCircleOutlineRegular size={14} aria-hidden="true" />{label}</span>
}

function CardHead({ title, subtitle, icon, fallback, official, href, t }: Pick<LibraryDetailProps, 't'> & {
  readonly title: string
  readonly subtitle: string | undefined
  readonly icon: string | undefined
  readonly fallback: 'git' | 'command' | 'url'
  readonly official: boolean
  readonly href: string | undefined
}): ReactNode {
  return (
    <div className={css.head}>
      <LibraryIcon src={icon} source={fallback} size={32} />
      <div className={css.titles}>
        <span className={css.title}>
          {href === undefined ? <span className={css.titleText}>{title}</span>
            : <a className={css.titleText} href={href} target="_blank" rel="noreferrer noopener" title={title}>{title}</a>}
          {official ? <span className={css.official} role="img" aria-label={t('discover.official')} title={t('discover.official')}><IconCheckCircleOutlineRegular size={14} /></span> : null}
        </span>
        <span className={css.subtitle} title={subtitle}>{subtitle}</span>
      </div>
    </div>
  )
}

/** The word a card names a server's launch by: its runner, or that it is remote. */
function launchTag(entry: McpCatalogEntry, t: LibraryDetailProps['t']): string {
  return entry.launch.transport === 'stdio' ? entry.launch.command : t('discover.remote')
}

/** Whether adding a server needs nothing from the user: a remote server without required values. */
function direct(entry: McpCatalogEntry): boolean {
  return entry.launch.transport === 'streamable-http' && entry.inputs.length === 0
}

function ServerCards(props: LibraryDetailProps & { readonly limit: number; readonly onMore: () => void }): ReactNode {
  const { limit, onMore, saveServer, startSignIn, searchCatalog, t } = props
  const { entries, query } = props.useCatalog(state => state.servers)
  const library = props.useLibrary(state => state)
  const [adding, setAdding] = useState<McpCatalogEntry>()
  const taken = useMemo(() => library.items.filter(item => item.kind === 'mcp' && item.present).map(item => item.name), [library.items])
  const save = useCallback(async (entry: McpCatalogEntry, name: string, values: Readonly<Record<string, string>>): Promise<boolean> => {
    const draft = catalogDraft(entry, name, values)
    if (!await saveServer(draft, 'add')) return false
    if (draft.auth === 'oauth') startSignIn(name)
    // The catalog marks what is configured, so it is asked again.
    searchCatalog('mcp', query)
    return true
  }, [saveServer, startSignIn, searchCatalog, query])
  const add = useCallback((entry: McpCatalogEntry): void => {
    if (direct(entry)) void save(entry, freeName(entry.name, taken), {})
    else setAdding(entry)
  }, [save, taken])
  const close = useCallback((): void => { setAdding(undefined) }, [])
  const shown = entries.slice(0, limit)
  const editable = library.configured?.available === true
  return (
    <>
      {editable || library.status !== 'ready' ? null : <p className={css.alert}>{t('mcp.unavailable')}</p>}
      {shown.length === 0 ? null : (
        <ul className={css.cards}>
          {shown.map(entry => <ServerCard key={entry.id} {...props} entry={entry} disabled={!editable || library.busy} onAdd={add} />)}
        </ul>
      )}
      <More hidden={entries.length - shown.length} onMore={onMore} t={t} />
      {adding === undefined ? null
        : <AddServerDialog {...props} entry={adding} taken={taken} busy={library.busy} onSave={save} onClose={close} />}
    </>
  )
}

/** The entry's name, numbered when another server has it. */
function freeName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name
  let at = 2
  while (taken.includes(`${name}-${String(at)}`)) at++
  return `${name}-${String(at)}`
}

function ServerCard({ entry, disabled, onAdd, describeServer, useLibrary, t }: LibraryDetailProps & {
  readonly entry: McpCatalogEntry
  readonly disabled: boolean
  readonly onAdd: (entry: McpCatalogEntry) => void
}): ReactNode {
  const remoteIcons = useLibrary(state => state.remoteIcons)
  const add = useCallback((): void => { onAdd(entry) }, [onAdd, entry])
  return (
    <li className={css.card} data-catalog-entry={entry.id}>
      <CardHead title={entry.title} icon={remoteIcons ? entry.icon : undefined} fallback={entry.launch.transport === 'stdio' ? 'command' : 'url'}
        official={entry.featured} href={entry.homepage} t={t} subtitle={entry.publisher} />
      <p className={css.text}>{describeServer(entry)}</p>
      <div className={css.foot}>
        <span className={css.fact}>
          {launchTag(entry, t)}
          {entry.signIn ? <span>· {t('discover.signIn')}</span>
            : entry.inputs.some(input => input.required && input.secret) ? <span>· {t('discover.key')}</span> : null}
          {entry.stars === undefined ? null : <span title={t('discover.starsHint')}>· ★ {COMPACT.format(entry.stars)}</span>}
        </span>
        {entry.existing !== undefined ? <Added label={t('discover.added')} /> : (
          <Button variant="outline" size="sm" disabled={disabled} aria-label={`${t('discover.add')} ${entry.title}`} onClick={add}>
            {t(direct(entry) ? 'discover.add' : 'discover.addMore')}
          </Button>
        )}
      </div>
    </li>
  )
}

/** What a catalog server runs or reaches, the values it needs, and the name it gets, confirmed in one step. */
function AddServerDialog({ entry, taken, busy, onSave, onClose, describeServer, useLibrary, dismissFailure, t }: LibraryDetailProps & {
  readonly entry: McpCatalogEntry
  readonly taken: readonly string[]
  readonly busy: boolean
  readonly onSave: (entry: McpCatalogEntry, name: string, values: Readonly<Record<string, string>>) => Promise<boolean>
  readonly onClose: () => void
}): ReactNode {
  const [name, setName] = useState(() => freeName(entry.name, taken))
  const [values, setValues] = useState<Readonly<Record<string, string>>>({})
  const [submitted, setSubmitted] = useState(false)
  const failure = useLibrary(state => state.failure)
  const set = useCallback((key: string, value: string): void => { setValues(current => ({ ...current, [key]: value })) }, [])
  const rename = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setName(event.target.value) }, [])
  const missing = entry.inputs.filter(input => input.required && (values[input.key]?.trim() ?? '') === '')
  const problems = validateDraft(catalogDraft(entry, name, values), taken)
  const save = useCallback(async (): Promise<void> => {
    if (await onSave(entry, name, values)) onClose()
  }, [onSave, entry, name, values, onClose])
  const submit = useCallback((): void => {
    setSubmitted(true)
    if (missing.length > 0 || problems.length > 0) return
    dismissFailure()
    void save()
  }, [missing.length, problems.length, dismissFailure, save])
  const { launch } = entry
  const line = launch.transport === 'stdio' ? [launch.command, ...launch.args].join(' ') : launch.url
  return (
    <Modal open title={t('discover.addTitle', { name: entry.title })} closeLabel={t('mcp.close')} onClose={onClose} description={describeServer(entry)}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('mcp.cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={submit}>{t(launch.transport === 'stdio' ? 'discover.addAndRun' : 'discover.add')}</Button>
        </>
      )}
    >
      <div className={dialogCss.body} data-library-add-server={entry.id}>
        <code className={dialogCss.command}>{line}</code>
        {launch.transport === 'stdio' ? <p className={dialogCss.muted}>{t('discover.stdioRisk')}</p> : null}
        {entry.inputs.map(input => (
          <CatalogInput key={input.key} input={input} value={values[input.key] ?? ''} missing={submitted && missing.includes(input)} onChange={set} t={t} />
        ))}
        <label className={dialogCss.field}>
          <span className={dialogCss.fieldLabel}>{t('form.name')}</span>
          <Input value={name} onChange={rename} />
        </label>
        {submitted ? problems.map(problem => <p key={problem} className={dialogCss.alert} role="alert">{t(`problem.${problem}`)}</p>) : null}
        {submitted && failure !== null ? <p className={dialogCss.alert} role="alert">{failure}</p> : null}
      </div>
    </Modal>
  )
}

function CatalogInput({ input, value, missing, onChange, t }: Pick<LibraryDetailProps, 't'> & {
  readonly input: McpCatalogInput
  readonly value: string
  readonly missing: boolean
  readonly onChange: (key: string, value: string) => void
}): ReactNode {
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    onChange(input.key, event.target.value)
  }, [onChange, input.key])
  return (
    <label className={dialogCss.field}>
      <span className={dialogCss.fieldLabel}>{input.required ? input.label : t('discover.optional', { label: input.label })}</span>
      <Input type={input.secret ? 'password' : 'text'} autoComplete="off" value={value} placeholder={input.placeholder ?? input.key} aria-invalid={missing || undefined}
        onChange={change} />
      {input.description === undefined ? null : <span className={dialogCss.muted}>{input.description}</span>}
      {missing ? <span className={dialogCss.alert} role="alert">{t('discover.required')}</span> : null}
    </label>
  )
}
