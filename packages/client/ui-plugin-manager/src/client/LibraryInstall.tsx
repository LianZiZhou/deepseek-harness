/** The sheet that installs Skills from a repository or folder, and the dialog that writes a new one. */
import { useCallback, useId, useMemo, useState, type ChangeEvent, type ReactNode, type SubmitEvent } from 'react'
import type { SkillInstallTarget, SkillProbeItem, SkillProbeValue } from '@deepseek-ai/dsh-api-remotes/client'
import {
  Button, Checkbox, IconSearchOutlineRegular, Input, Modal, Tag, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ChoiceMenu } from './LibraryControls.tsx'
import type { LibraryDetailProps } from './LibraryDetail.tsx'
import { Findings } from './LibrarySkill.tsx'
import { hasWarning, installable, type InstallState } from './library-install.ts'
import css from './LibraryDialog.module.css'

/** Skills of a source above which the sheet offers a filter. */
const FILTER_ABOVE = 8

/** A menu of the folders a Skill can be written to. */
function TargetMenu({ useLibrary, useInstall, setTarget, t }: Pick<LibraryDetailProps, 'useLibrary' | 'useInstall' | 'setTarget' | 't'>): ReactNode {
  const targets = useLibrary(state => state.installTargets)
  const chosen = useInstall(state => state.target)
  const target = targets.find(folder => folder.target === chosen) ?? targets[0]
  const select = useCallback((id: string): void => {
    const next: SkillInstallTarget | undefined = targets.find(folder => folder.target === id)?.target
    if (next !== undefined) setTarget(next)
  }, [targets, setTarget])
  if (target === undefined) return null
  const items: MenuEntry[] = targets.map(folder => ({ id: folder.target, label: `${t(`target.${folder.target}`)} · ${folder.directory}` }))
  return <ChoiceMenu label={t('target.label')} value={t(`target.${target.target}`)} items={items} selected={target.target} onSelect={select} />
}

/**
 * The installation sheet: an address, the Skills it holds with the findings of the chosen ones, and the folder they go to.
 * @param props - the page props.
 * @returns the sheet, or null while it is closed.
 */
export function InstallSheet(props: LibraryDetailProps): ReactNode {
  const { t, setAddress, readSource, installPicked, closeInstall } = props
  const install = props.useInstall(state => state)
  const [filter, setFilter] = useState('')
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setAddress(event.target.value) }, [setAddress])
  const changeFilter = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setFilter(event.target.value) }, [])
  const read = useCallback((event: SubmitEvent): void => {
    event.preventDefault()
    readSource()
  }, [readSource])
  const probe = install.probe
  const chosen = useMemo(() => probe?.skills.filter(skill => install.picked.includes(skill.path)) ?? [], [probe, install.picked])
  const replaced = chosen.filter(skill => skill.existing !== undefined).length
  const submit = useCallback((): void => { installPicked(replaced > 0) }, [installPicked, replaced])
  if (!install.open) return null
  const busy = install.status === 'reading' || install.status === 'installing'
  const warned = chosen.some(skill => hasWarning(install.findings[skill.path]))
  let label = t(warned ? 'install.anyway' : 'install.submit', { count: String(chosen.length) })
  if (install.status === 'installing') label = t('install.running')
  else if (chosen.length === 0) label = t('install.title')
  else if (replaced > 0) label = t('install.replace', { count: String(chosen.length) })
  return (
    <Modal open title={t('install.title')} closeLabel={t('mcp.close')} onClose={closeInstall} className={css.wide as string}
      contentClassName={css.scroll as string}
      footer={probe === undefined ? undefined : (
        <>
          <TargetMenu {...props} />
          <span className={css.spring} />
          <Button variant="primary" disabled={busy || chosen.length === 0} onClick={submit}>{label}</Button>
        </>
      )}
    >
      <div className={css.body} data-library-install={install.status}>
        <form className={css.address} onSubmit={read}>
          <Input className={css.grow as string} aria-label={t('install.address')} placeholder={t('install.placeholder')} value={install.address}
            data-modal-autofocus="" onChange={change} />
          <Button type="submit" variant={probe === undefined ? 'primary' : 'outline'} disabled={busy || install.address.trim() === ''}>
            {t(install.status === 'reading' ? 'install.reading' : 'install.read')}
          </Button>
        </form>
        {install.failure === null ? null : <p className={css.alert} role="alert">{install.failure}</p>}
        {probe === undefined ? (
          <p className={css.muted}>{t('install.hint')}</p>
        ) : (
          <>
            <ProbeHead probe={probe} />
            <ProbeList {...props} probe={probe} install={install} filter={filter} onFilter={changeFilter} />
          </>
        )}
      </div>
    </Modal>
  )
}

function ProbeHead({ probe }: { readonly probe: SkillProbeValue }): ReactNode {
  const { source } = probe
  if (source.kind === 'directory') {
    return <p className={css.muted}>{source.path}</p>
  }
  return (
    <p className={css.muted}>
      {source.repository ?? source.url} <code>{[source.ref, source.commit.slice(0, 7)].filter(Boolean).join(' @ ')}</code>
    </p>
  )
}

function ProbeList({ probe, install, filter, onFilter, pickSkills, t }: Pick<LibraryDetailProps, 'pickSkills' | 't'> & {
  readonly probe: SkillProbeValue
  readonly install: InstallState
  readonly filter: string
  readonly onFilter: (event: ChangeEvent<HTMLInputElement>) => void
}): ReactNode {
  const words = filter.trim().toLowerCase()
  const shown = probe.skills.filter(skill => words === '' || `${skill.name} ${skill.description}`.toLowerCase().includes(words))
  const free = shown.filter(installable)
  const picked = free.filter(skill => install.picked.includes(skill.path)).length
  const all = useCallback((include: boolean): void => { pickSkills(free.map(skill => skill.path), include) }, [pickSkills, free])
  if (probe.skills.length === 0) return <p className={css.muted}>{t('install.none')}</p>
  return (
    <div>
      {probe.skills.length === 1 ? null : (
        <div className={css.pickBar}>
          <Checkbox label={t('install.pickAll', { count: String(free.length) })} checked={picked > 0 && picked === free.length}
            disabled={free.length === 0} indeterminate={picked > 0 && picked < free.length} onChange={all} />
          {probe.skills.length > FILTER_ABOVE ? (
            <Input type="search" icon={<IconSearchOutlineRegular size={14} />} className={css.pickFilter as string}
              aria-label={t('install.filter')} placeholder={t('install.filter')} value={filter} onChange={onFilter} />
          ) : null}
        </div>
      )}
      <ul className={css.picks}>
        {shown.map(skill => (
          <ProbeRow key={skill.path} skill={skill} install={install} pickSkills={pickSkills} t={t} />
        ))}
      </ul>
    </div>
  )
}

function ProbeRow({ skill, install, pickSkills, t }: Pick<LibraryDetailProps, 'pickSkills' | 't'> & {
  readonly skill: SkillProbeItem
  readonly install: InstallState
}): ReactNode {
  const checked = install.picked.includes(skill.path)
  const change = useCallback((include: boolean): void => { pickSkills([skill.path], include) }, [pickSkills, skill.path])
  const findings = install.findings[skill.path]
  return (
    <li className={css.pick} data-library-pick={skill.name} data-picked={checked || undefined}>
      <div className={css.pickHead}>
        <Checkbox label={skill.name === '' ? skill.path : skill.name} checked={checked} disabled={!installable(skill)} onChange={change} />
        {skill.existing === undefined ? null : <Tag tone={skill.existing.sameSource ? 'quiet' : 'warning'}>{t(skill.existing.sameSource ? 'install.owned' : 'install.taken')}</Tag>}
        {skill.problem === undefined ? null : <Tag tone="warning">{t(`install.${skill.problem}`)}</Tag>}
        {hasWarning(findings) ? <Tag tone="warning">{t('finding.warning')}</Tag> : null}
      </div>
      <p className={css.pickText}>{skill.description}</p>
      {checked && findings !== undefined ? <Findings findings={findings} t={t} /> : null}
    </li>
  )
}

/**
 * Write a new Skill: its name, when to use it, and its instructions.
 * @param props - the page props and the close action.
 * @returns the dialog.
 */
export function NewSkillDialog(props: LibraryDetailProps & { readonly onClose: () => void }): ReactNode {
  const { t, createSkill, onClose } = props
  const id = useId()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [instructions, setInstructions] = useState('')
  const [failure, setFailure] = useState<string>()
  const [saving, setSaving] = useState(false)
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    // Skill names are lowercase words joined by hyphens, so spaces and capitals are corrected while typing.
    setName(event.target.value.toLowerCase().replace(/[\s_]+/g, '-'))
  }, [])
  const changeDescription = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => { setDescription(event.target.value) }, [])
  const changeInstructions = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => { setInstructions(event.target.value) }, [])
  const save = useCallback(async (): Promise<void> => {
    setSaving(true)
    const refused = await createSkill({ name, description: description.trim(), instructions })
    setSaving(false)
    if (refused === undefined) onClose()
    else setFailure(refused)
  }, [createSkill, name, description, instructions, onClose])
  const submit = useCallback((): void => { void save() }, [save])
  const complete = name !== '' && description.trim() !== ''
  return (
    <Modal open title={t('create.title')} closeLabel={t('mcp.close')} onClose={onClose} className={css.wide as string} contentClassName={css.scroll as string}
      footer={(
        <>
          <TargetMenu {...props} />
          <span className={css.spring} />
          <Button variant="primary" disabled={!complete || saving} onClick={submit}>{t('create.submit')}</Button>
        </>
      )}
    >
      <div className={css.body} data-library-create="">
        <Field id={`${id}-name`} label={t('create.name')}>
          <Input id={`${id}-name`} value={name} placeholder="release-notes" data-modal-autofocus="" onChange={changeName} />
        </Field>
        <Field id={`${id}-description`} label={t('create.description')}>
          <textarea id={`${id}-description`} className={css.textarea} rows={2} value={description} placeholder={t('create.descriptionHint')}
            onChange={changeDescription} />
        </Field>
        <Field id={`${id}-instructions`} label={t('create.instructions')}>
          <textarea id={`${id}-instructions`} className={css.textarea} rows={8} value={instructions} placeholder={t('create.instructionsHint')}
            onChange={changeInstructions} />
        </Field>
        {failure === undefined ? null : <p className={css.alert} role="alert">{failure}</p>}
      </div>
    </Modal>
  )
}

function Field({ id, label, children }: { readonly id: string; readonly label: string; readonly children: ReactNode }): ReactNode {
  return <div className={css.field}><label htmlFor={id} className={css.fieldLabel}>{label}</label>{children}</div>
}
