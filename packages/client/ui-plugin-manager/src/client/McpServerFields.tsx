/**
 * The MCP server form's fields over a server draft: the name, the transport, a remote server's URL, authentication,
 * and headers or a local command's arguments, environment, and working directory, and the draft's problems. It renders
 * the draft model of `@deepseek-ai/dsh-mcp-manager/server-form`, which the experimental Connectors tab's own form also
 * uses; a feature plugin cannot import another plugin's components, so the two forms keep separate components.
 */
import { useCallback, useMemo, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  Button, Checkbox, IconCloseOutlineRegular, IconPlusOutlineRegular, Input, SegmentedControl, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AuthKind, DraftProblem, DraftRow, ServerDraft, Transport } from '@deepseek-ai/dsh-mcp-manager/server-form'
import css from './McpServerFields.module.css'

/** Dictionary keys the form's fields read; a dictionary that renders the form defines each one. */
export type McpServerFormKey =
  | 'form.name' | 'form.transport' | 'form.remote' | 'form.stdio' | 'form.url' | 'form.urlPlaceholder' | 'form.auth'
  | 'form.authNone' | 'form.authToken' | 'form.authOAuth' | 'form.token' | 'form.storedSecret' | 'form.clientId'
  | 'form.scope' | 'form.headers' | 'form.command' | 'form.args' | 'form.env' | 'form.cwd' | 'form.addHeader'
  | 'form.addEnv' | 'form.addArg' | 'form.argLabel' | 'form.rowKey' | 'form.rowValue' | 'form.rowSecret' | 'form.removeRow'
  | `problem.${DraftProblem}`

/** Translator of the form's keys with `{name}` template params. */
export type McpServerFormTranslate = (key: McpServerFormKey, params?: Record<string, unknown>) => string

/** Stable React keys for an editable list whose items only change by append, removal, or edit in place. */
function useStableKeys(length: number): {
  readonly keys: readonly number[]
  readonly append: () => void
  readonly drop: (at: number) => void
} {
  const [state, setState] = useState(() => ({ counter: length, keys: Array.from({ length }, (_, at) => at) }))
  const append = useCallback((): void => {
    setState(current => ({ counter: current.counter + 1, keys: [...current.keys, current.counter] }))
  }, [])
  const drop = useCallback((at: number): void => {
    setState(current => ({ ...current, keys: current.keys.filter((_, other) => other !== at) }))
  }, [])
  return { keys: state.keys, append, drop }
}

/** Draft fields that hold one text value. */
type TextFieldName = 'name' | 'command' | 'cwd' | 'url' | 'token' | 'clientId' | 'scope'

/** A labeled text input over one draft field. */
function TextField(props: {
  readonly field: TextFieldName
  readonly label: string
  readonly value: string
  readonly onPatch: (change: Partial<ServerDraft>) => void
  readonly disabled?: boolean
  readonly secret?: boolean
  readonly placeholder?: string | undefined
}): ReactNode {
  const { field, onPatch } = props
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => { onPatch({ [field]: event.target.value }) }, [field, onPatch])
  return (
    <label className={css.field}>
      <span className={css.label}>{props.label}</span>
      <Input value={props.value} disabled={props.disabled} type={props.secret === true ? 'password' : 'text'}
        placeholder={props.placeholder} onChange={change} />
    </label>
  )
}

/** Remove one row of an editable list. */
function RemoveRowButton({ onRemove, t }: { readonly onRemove: () => void; readonly t: McpServerFormTranslate }): ReactNode {
  return (
    <Tooltip label={t('form.removeRow')} side="top" delayMs={500} focusDelayMs={500} portal>
      <Button variant="ghost" size="sm" className={css.remove} aria-label={t('form.removeRow')} onClick={onRemove}
        icon={<IconCloseOutlineRegular size={14} />} />
    </Tooltip>
  )
}

/** One header or environment row. */
function SecretRow({ row, at, onEdit, onRemove, t }: {
  readonly row: DraftRow
  readonly at: number
  readonly onEdit: (at: number, change: Partial<DraftRow>) => void
  readonly onRemove: (at: number) => void
  readonly t: McpServerFormTranslate
}): ReactNode {
  const key = useCallback((event: ChangeEvent<HTMLInputElement>): void => { onEdit(at, { key: event.target.value }) }, [at, onEdit])
  const value = useCallback((event: ChangeEvent<HTMLInputElement>): void => { onEdit(at, { value: event.target.value }) }, [at, onEdit])
  const secret = useCallback((next: boolean): void => { onEdit(at, { secret: next, value: '', ref: undefined }) }, [at, onEdit])
  const remove = useCallback((): void => { onRemove(at) }, [at, onRemove])
  return (
    <div className={css.row}>
      <Input aria-label={t('form.rowKey')} placeholder={t('form.rowKey')} value={row.key} onChange={key} />
      <Input aria-label={t('form.rowValue')} type={row.secret ? 'password' : 'text'} value={row.value}
        placeholder={row.secret && row.ref !== undefined ? t('form.storedSecret') : t('form.rowValue')} onChange={value} />
      <Checkbox checked={row.secret} label={t('form.rowSecret')} onChange={secret} />
      <RemoveRowButton onRemove={remove} t={t} />
    </div>
  )
}

/** Header or environment rows: a name, a value, and whether the value is stored as a secret. */
function SecretRows(props: {
  readonly field: 'env' | 'headers'
  readonly legend: string
  readonly addLabel: string
  readonly rows: readonly DraftRow[]
  readonly onPatch: (change: Partial<ServerDraft>) => void
  readonly t: McpServerFormTranslate
}): ReactNode {
  const { field, rows, onPatch, t } = props
  const { keys, append, drop } = useStableKeys(rows.length)
  const edit = useCallback((at: number, change: Partial<DraftRow>): void => {
    onPatch({ [field]: rows.map((row, other) => other === at ? { ...row, ...change } : row) })
  }, [field, rows, onPatch])
  const remove = useCallback((at: number): void => {
    drop(at)
    onPatch({ [field]: rows.filter((_, other) => other !== at) })
  }, [drop, field, rows, onPatch])
  const add = useCallback((): void => {
    append()
    onPatch({ [field]: [...rows, { key: '', value: '', secret: false }] })
  }, [append, field, rows, onPatch])
  return (
    <fieldset className={css.rows}>
      <legend className={css.label}>{props.legend}</legend>
      {rows.map((row, at) => <SecretRow key={keys[at]} row={row} at={at} onEdit={edit} onRemove={remove} t={t} />)}
      <Button variant="ghost" size="sm" className={css.add} icon={<IconPlusOutlineRegular size={13} />} onClick={add}>
        {props.addLabel}
      </Button>
    </fieldset>
  )
}

/** One argument of a local command. */
function ArgumentRow({ arg, at, onEdit, onRemove, t }: {
  readonly arg: string
  readonly at: number
  readonly onEdit: (at: number, value: string) => void
  readonly onRemove: (at: number) => void
  readonly t: McpServerFormTranslate
}): ReactNode {
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => { onEdit(at, event.target.value) }, [at, onEdit])
  const remove = useCallback((): void => { onRemove(at) }, [at, onRemove])
  return (
    <div className={css.argRow}>
      <Input aria-label={t('form.argLabel', { index: String(at + 1) })} value={arg} onChange={change} />
      <RemoveRowButton onRemove={remove} t={t} />
    </div>
  )
}

/** The arguments of a local command, one input each. */
function ArgumentRows({ args, onPatch, t }: {
  readonly args: readonly string[]
  readonly onPatch: (change: Partial<ServerDraft>) => void
  readonly t: McpServerFormTranslate
}): ReactNode {
  const { keys, append, drop } = useStableKeys(args.length)
  const edit = useCallback((at: number, value: string): void => {
    onPatch({ args: args.map((other, index) => index === at ? value : other) })
  }, [args, onPatch])
  const remove = useCallback((at: number): void => {
    drop(at)
    onPatch({ args: args.filter((_, index) => index !== at) })
  }, [args, drop, onPatch])
  const add = useCallback((): void => { append(); onPatch({ args: [...args, ''] }) }, [append, args, onPatch])
  return (
    <fieldset className={css.rows}>
      <legend className={css.label}>{t('form.args')}</legend>
      {args.map((arg, at) => <ArgumentRow key={keys[at]} arg={arg} at={at} onEdit={edit} onRemove={remove} t={t} />)}
      <Button variant="ghost" size="sm" className={css.add} icon={<IconPlusOutlineRegular size={13} />} onClick={add}>
        {t('form.addArg')}
      </Button>
    </fieldset>
  )
}

/**
 * Render the form's fields over a draft and the problems the caller chose to show.
 * @param props - the draft and its change callback, whether the name is fixed, the control id prefix, the problems to
 *   list, and the form's translator.
 * @returns the fields.
 */
export function McpServerFields({ draft, onChange, nameLocked, idPrefix, problems, t }: {
  readonly draft: ServerDraft
  readonly onChange: (draft: ServerDraft) => void
  /** An edited server keeps its name, which keys its entry and credential references. */
  readonly nameLocked: boolean
  readonly idPrefix: string
  readonly problems: readonly DraftProblem[]
  readonly t: McpServerFormTranslate
}): ReactNode {
  const patch = useCallback((change: Partial<ServerDraft>): void => { onChange({ ...draft, ...change }) }, [draft, onChange])
  const transport = useCallback((next: Transport): void => { patch({ transport: next }) }, [patch])
  const auth = useCallback((next: AuthKind): void => { patch({ auth: next }) }, [patch])
  const transports = useMemo(() => [{ value: 'streamable-http' as const, label: t('form.remote') }, { value: 'stdio' as const, label: t('form.stdio') }], [t])
  const auths = useMemo(() => [
    { value: 'none' as const, label: t('form.authNone') },
    { value: 'token' as const, label: t('form.authToken') },
    { value: 'oauth' as const, label: t('form.authOAuth') },
  ], [t])
  const local = draft.transport === 'stdio'
  return (
    <div className={css.form}>
      <TextField field="name" label={t('form.name')} value={draft.name} disabled={nameLocked} onPatch={patch} />
      <div className={css.field}>
        <span className={css.label}>{t('form.transport')}</span>
        <SegmentedControl<Transport> id={`${idPrefix}-transport`} className={css.segments} label={t('form.transport')}
          value={draft.transport} options={transports} onChange={transport} />
      </div>
      {local
        ? (
          <>
            <TextField field="command" label={t('form.command')} value={draft.command} onPatch={patch} />
            <ArgumentRows args={draft.args} t={t} onPatch={patch} />
            <SecretRows field="env" legend={t('form.env')} addLabel={t('form.addEnv')} rows={draft.env} t={t} onPatch={patch} />
            <TextField field="cwd" label={t('form.cwd')} value={draft.cwd} onPatch={patch} />
          </>
        )
        : (
          <>
            <TextField field="url" label={t('form.url')} value={draft.url} placeholder={t('form.urlPlaceholder')} onPatch={patch} />
            <div className={css.field}>
              <span className={css.label}>{t('form.auth')}</span>
              <SegmentedControl<AuthKind> id={`${idPrefix}-auth`} className={css.segments} label={t('form.auth')} value={draft.auth}
                options={auths} onChange={auth} />
            </div>
            {draft.auth === 'token'
              ? (
                <TextField field="token" label={t('form.token')} value={draft.token} secret onPatch={patch}
                  placeholder={draft.tokenRef === undefined ? undefined : t('form.storedSecret')} />
              )
              : null}
            {draft.auth === 'oauth'
              ? (
                <>
                  <TextField field="clientId" label={t('form.clientId')} value={draft.clientId} onPatch={patch} />
                  <TextField field="scope" label={t('form.scope')} value={draft.scope} onPatch={patch} />
                </>
              )
              : null}
            <SecretRows field="headers" legend={t('form.headers')} addLabel={t('form.addHeader')} rows={draft.headers} t={t} onPatch={patch} />
          </>
        )}
      {problems.length === 0
        ? null
        : <ul className={css.problems} role="alert">{problems.map(problem => <li key={problem}>{t(`problem.${problem}`)}</li>)}</ul>}
    </div>
  )
}
