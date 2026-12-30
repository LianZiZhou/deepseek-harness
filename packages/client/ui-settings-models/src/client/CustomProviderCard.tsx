/**
 * Creates a route only after validating its endpoint, protocol and models. The route ID determines the
 * settings path. Write the profile in one mutation and store its key separately through credentials.
 * Reasoning levels belong to individual models.
 * @see [Adding and deleting providers](../../README.md#adding-and-deleting-providers)
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ConnectionTest } from './ConnectionTest.tsx'
import { EditorFooter } from './EditorFooter.tsx'
import { validateDeepSeekModels } from './DeepSeekModelsEditor.tsx'
import { FoldSection } from './FoldSection.tsx'
import { useKeptEdit } from './kept-edit.ts'
import type { KeptEdit } from './kept-edit.ts'
import { keysFailure, KeysInput, keysOf, NO_KEYS } from './KeysInput.tsx'
import type { KeysDraft } from './KeysInput.tsx'
import { ModelListEditor } from './ModelListEditor.tsx'
import type { ModelDraft } from './ModelListEditor.tsx'
import { validateReasoningEfforts } from './ModelReasoningEfforts.tsx'
import { deriveKeyRef } from './key-ref.ts'
import { useInvalidFocus } from './useInvalidFocus.ts'
import { protocolLabel } from './protocol-label.ts'
import { MAIN_ACCOUNT, newKeyAccounts, proxyPasswordRef, proxyWrite } from './provider-accounts.ts'
import { splitProxyAddress } from './proxy-address.ts'
import type { ProxyDraft } from './proxy-address.ts'
import { proxyDraftValid, ProxyField } from './ProxyField.tsx'
import { HeadersField } from './RequestOptions.tsx'
import { protocolNeedsKey, protocolReasoningLevels } from './protocol-rules.ts'
import type { ModelsOperations } from './operations.ts'
import type { en, ModelsKey } from './locales.ts'
import styles from './ModelsSection.module.css'

/** The settings namespace a hand-declared provider is written into. */
const NS = 'llm-pi-ai'

/**
 * A route id usable as a settings key AND as the stem of a credential name.
 * The leading letter is the second half of that: `deriveKeyRef` uppercases the
 * id and replaces every non-alphanumeric run with `_`, and a credential
 * reference is a POSIX shell identifier, which cannot start with a digit. A
 * digit-leading id passes every check this card makes and then fails at the
 * credential seam with a raw regular expression the user cannot act on.
 */
const ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

/**
 * Endpoint examples for protocols whose SDK expects a different base than an
 * OpenAI-compatible `/v1`: Anthropic's SDK appends `/v1/messages`, and the
 * Gemini protocol expects the API version in the base URL.
 */
const BASE_URL_PLACEHOLDERS: Readonly<Record<string, ModelsKey>> = {
  'anthropic-messages': 'customAnthropicBaseUrlPlaceholder',
  'google-generative-ai': 'customGeminiBaseUrlPlaceholder',
}

function isHttpUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/** Turn text into a route id; empty when it has no Latin letter to start with. */
function routeOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '')
}

/**
 * Suggest the id of a new provider from its name, else from its endpoint's host.
 * @param name - the typed display name.
 * @param baseURL - the typed endpoint.
 * @param taken - ids in use.
 * @returns an unused id, or an empty string while neither names one.
 */
export function suggestRoute(name: string, baseURL: string, taken: readonly string[]): string {
  const labels = (URL.parse(baseURL.trim())?.hostname ?? '').split('.').filter(label => !['api', 'www'].includes(label))
  const route = routeOf(name) || routeOf((labels.length > 1 ? labels.slice(0, -1) : labels).join('-'))
  if (route === '' || !taken.includes(route)) return route
  let number = 2
  while (taken.includes(`${route}-${String(number)}`)) number += 1
  return `${route}-${String(number)}`
}

/** A requirement of the card that no field reports until a create is refused for it. */
type Requirement = 'route' | 'baseURL' | 'models' | 'key'

/** The typed values of a provider that is not created yet. */
export interface CustomProviderDraft {
  /** Revision of the settings the draft was opened on. */
  readonly openedAt: number
  readonly typedRoute: string
  readonly displayName: string
  readonly baseURL: string
  readonly protocol: string
  readonly keyDraft: KeysDraft
  readonly proxy: ProxyDraft
  readonly headers: unknown
  readonly models: readonly ModelDraft[]
}

/** Props of {@link CustomProviderCard}. */
export interface CustomProviderCardProps {
  /** Route ids already declared, so the card refuses to shadow one. */
  taken: readonly string[]
  /** Wire protocols the adapter can serve, in the order it reports them. */
  protocols: readonly string[]
  /** Reasoning levels the adapter's schema accepts, in escalation order; empty shows no reasoning control. */
  reasoningLevels: readonly string[]
  /**
   * Revision of the `llm-pi-ai` user section this card opened at, sent with
   * the create so a route another tab declared meanwhile is a refusal rather
   * than a silent overwrite of its whole profile.
   */
  revision: number
  /** Display name to start with, such as the text a search did not find. */
  initialName?: string
  /** The Host operations this card writes and interrogates through. */
  operations: ModelsOperations
  /** Section copy. */
  t: (key: keyof typeof en) => string
  /** Disable writes (read-only settings provider). */
  readOnly: boolean
  /** Close the card; `changed` reports whether a provider was created. */
  onClose: (changed: boolean) => void
  /** Called with the new provider's route id once its profile is stored; its key can still be outstanding. */
  onCreated?: (route: string) => void
  /** Called once per change with whether the card holds typed values. */
  onDirtyChange?: (dirty: boolean) => void
  /** Where the owner's page keeps the typed values while it is not shown. */
  kept?: KeptEdit<CustomProviderDraft>
}

/**
 * Render the custom-provider creation card.
 * @param props - existing routes, protocol choices, wire faces, and copy.
 * @returns the creation card.
 */
export function CustomProviderCard(props: CustomProviderCardProps): ReactNode {
  const { taken, protocols, reasoningLevels, operations, t, onClose, onDirtyChange } = props
  // The write is checked against the revision on which this draft was opened.
  const [resumed] = useState(() => props.kept?.current)
  const [openedAt] = useState(() => resumed?.openedAt ?? props.revision)
  const [typedRoute, setRoute] = useState(resumed?.typedRoute ?? '')
  const [displayName, setDisplayName] = useState(() => resumed?.displayName ?? props.initialName ?? '')
  const [baseURL, setBaseURL] = useState(resumed?.baseURL ?? '')
  const [protocol, setProtocol] = useState(resumed?.protocol ?? protocols[0] ?? '')
  const [keyDraft, setKeyDraft] = useState<KeysDraft>(resumed?.keyDraft ?? NO_KEYS)
  const [proxy, setProxy] = useState<ProxyDraft>(resumed?.proxy ?? { address: undefined })
  const [headers, setHeaders] = useState<unknown>(resumed?.headers)
  const [moreOpen, setMoreOpen] = useState(false)
  const [models, setModels] = useState<readonly ModelDraft[]>(resumed?.models ?? [])
  const [busy, setBusy] = useState(false)
  const keys = keysOf(keyDraft)
  const suggested = suggestRoute(displayName, baseURL, taken)
  const dirty = [typedRoute, displayName, baseURL, keyDraft.typed].some(value => value.length > 0) || keys.length > 0 || models.length > 0
    || proxy.address !== undefined || headers !== undefined
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  const [failure, setFailure] = useState<string | undefined>(undefined)
  /**
   * The profile write landed. Only the key write can still be outstanding, so
   * the fields that describe the provider are settled and the retry path is
   * the credential alone.
   */
  const [created, setCreated] = useState<string | undefined>(undefined)
  const committed = created !== undefined
  useKeptEdit(props.kept, useMemo((): CustomProviderDraft | undefined => dirty && !busy && !committed
    ? { openedAt, typedRoute, displayName, baseURL, protocol, keyDraft, proxy, headers, models }
    : undefined, [baseURL, busy, committed, dirty, displayName, headers, keyDraft, models, openedAt, protocol, proxy, typedRoute]))
  const route = created ?? (typedRoute === '' ? suggested : typedRoute)
  /** Refused creates so far, and the requirements the last one found unmet. */
  const [refused, setRefused] = useState<{ attempt: number; unmet: ReadonlySet<Requirement> }>({ attempt: 0, unmet: new Set() })
  const card = useInvalidFocus(refused.attempt)
  const disabled = props.readOnly || busy
  /** Everything but the key stops being editable once the provider exists. */
  const profileDisabled = disabled || committed

  const routeInvalid = route.length > 0 && !ROUTE_PATTERN.test(route)
  const routeTaken = !committed && taken.includes(route)
  const normalizedBaseURL = baseURL.trim()
  const baseUrlInvalid = baseURL.length > 0 && !isHttpUrl(normalizedBaseURL)
  // Rows are checked by the same per-row validator the editor cards use, so a
  // bad row is named by its position here too. Capacities have route-level
  // fallbacks; what a route cannot default is at least one model. Every row of
  // this hand-declared route edits its reasoning levels, so they are checked too.
  const reasoning = protocolReasoningLevels(protocol, reasoningLevels)
  const modelFailure = validateDeepSeekModels(models)
    ?? validateReasoningEfforts(models, reasoning.levelsOnly ? reasoning.levels : undefined)
  // A blank key is a legal choice only where the protocol can authenticate without one.
  const keyMissing = protocolNeedsKey(protocol) && keyDraft.several.length === 0 && keyDraft.typed.trim().length === 0
  const keyFailure = keyMissing ? 'keyRequired' as const : keysFailure(keyDraft)
  // A blank field supplies no key: a route may legitimately authenticate
  // through the provider's own ambient discovery.
  const [firstKey, ...otherKeys] = keys
  /** The requirements a blank or untouched field leaves unmet, which only a refused create reports. */
  const unmet = new Set<Requirement>([
    ...route.length === 0 ? ['route' as const] : [],
    ...normalizedBaseURL.length === 0 ? ['baseURL' as const] : [],
    ...models.length === 0 ? ['models' as const] : [],
    ...keyMissing ? ['key' as const] : [],
  ])
  const ready = unmet.size === 0 && !routeInvalid && !routeTaken && !baseUrlInvalid
    && modelFailure === undefined && keyFailure === undefined && proxyDraftValid(proxy.address)
  /** The proxy the profile stores, and the password that accompanies it. */
  const plannedProxy = proxyWrite({}, proxy, proxyPasswordRef(route))
  /** Whether the last refused create found this requirement unmet and it still is. */
  const reported = (requirement: Requirement): boolean => refused.unmet.has(requirement) && unmet.has(requirement)

  const keyFailureStyle = keyMissing && !reported('key') ? 'advancedHint' : 'error'

  /** Perform the create, returning a failure message or undefined. */
  const createOnce = async (): Promise<string | undefined> => {
    const keyRef = deriveKeyRef(route)
    const storesKey = firstKey !== undefined
    const others = newKeyAccounts(route, [{ id: MAIN_ACCOUNT, apiKeyEnv: keyRef }], otherKeys.length)
    if (!committed) {
      const profile = {
        ...displayName.length === 0 ? {} : { displayName },
        // The profile names the conventional reference only when this card is
        // about to store a key, matching the editor: a route declared with the
        // key left blank keeps its provider-native auth path (a credential
        // chain, ADC) instead of resolving a reference nothing ever sets.
        ...storesKey ? { apiKeyEnv: keyRef } : {},
        api: protocol,
        baseURL: normalizedBaseURL,
        models: models.map(model => ({ ...model })),
        ...others.length === 0 ? {} : { accounts: others.map(({ id, ref }) => ({ id, apiKeyEnv: ref })) },
        ...headers === undefined ? {} : { headers },
        ...plannedProxy.fields,
      }
      // `taken` is a snapshot too, so the id check alone cannot see a route
      // declared after this card opened; the revision makes that race a
      // `settings-conflict` instead of a write over the other profile.
      const written = await operations.writeSettings(
        NS,
        [{ op: 'set', path: ['providers', route], value: profile as JsonValue }],
        openedAt,
      )
      if (written.kind !== 'written') {
        return written.kind === 'conflict' ? t('conflict') : written.message
      }
      // The provider now exists. A retry after the key write below fails must
      // not re-run this mutate: the revision it holds is the one this write
      // just superseded, so the Host would answer `settings-conflict` and the
      // key could never be stored from this card at all.
      setCreated(route)
      props.onCreated?.(route)
    }
    const { proxyPasswordEnv } = plannedProxy.fields
    const secrets = [
      ...storesKey ? [[keyRef, firstKey] as const] : [],
      ...others.map(({ ref }, index) => [ref, otherKeys[index] ?? ''] as const),
      ...proxyPasswordEnv === undefined || plannedProxy.password === undefined ? [] : [[proxyPasswordEnv, plannedProxy.password] as const],
    ]
    for (const [ref, value] of secrets) {
      const stored = await operations.storeCredential(ref, value)
      // The profile landed; saying the key did not is the only honest report,
      // and the retry above now goes straight back to this write.
      if (stored !== undefined) return stored
    }
    return undefined
  }

  const create = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      const outcome = await createOnce()
      if (outcome !== undefined) {
        setFailure(outcome)
        return
      }
      onClose(true)
    } finally {
      setBusy(false)
    }
  }

  const changeHeaders = useCallback((_path: readonly string[], next: unknown): void => { setHeaders(next) }, [])
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setDisplayName(event.target.value) }, [])

  const cancel = useCallback((): void => { onClose(committed) }, [committed, onClose])

  const submit = useCallback((): void => {
    if (ready) {
      void create()
      return
    }
    if (!proxyDraftValid(proxy.address)) setMoreOpen(true)
    setRefused({ attempt: refused.attempt + 1, unmet })
  }, [create, proxy.address, ready, refused.attempt, unmet])
  const draft = {
    baseURL: normalizedBaseURL,
    api: protocol,
    ...firstKey === undefined ? {} : { apiKey: firstKey },
    ...proxy.address === undefined ? {} : { proxy: splitProxyAddress(proxy.address).address },
    ...plannedProxy.password === undefined ? {} : { proxyPassword: plannedProxy.password },
  }

  return (
    <div ref={card} className={styles['editor']} data-footer-note={failure !== undefined || undefined}>
      {/* The two names of the route sit side by side, as do the protocol and
          the endpoint whose example it decides; a narrow card stacks each pair. */}
      <div className={styles['fieldPair']}>
        <div className={styles['field']}>
          <span className={styles['fieldLabel']}>{t('customDisplayName')}</span>
          <input
            className={styles['input']}
            type="text"
            value={displayName}
            placeholder={typedRoute.length === 0 ? t('customNamePlaceholder') : typedRoute}
            aria-label={t('customDisplayName')}
            disabled={profileDisabled}
            onChange={changeName}
          />
        </div>
        <div className={styles['field']}>
          <span className={styles['fieldLabel']}>{t('customRoute')}</span>
          <input
            className={styles['input']}
            type="text"
            value={typedRoute}
            placeholder={suggested === '' ? 'acme-gateway' : suggested}
            aria-label={t('customRoute')}
            aria-invalid={routeInvalid || routeTaken || reported('route')}
            disabled={profileDisabled}
            onChange={(event) => { setRoute(event.target.value) }}
          />
          {/* A rejected id reads as a fault, not as guidance — the same split the
              key field below already makes between its failure and its hint. A
              blank id is no valid id, so a refused create reports it in the same words. */}
          {routeInvalid || routeTaken || reported('route')
            ? <p className={styles['error']}>{t(routeTaken ? 'customRouteTaken' : 'customRouteInvalid')}</p>
            : <p className={styles['advancedHint']}>{t('customRouteHint')}</p>}
        </div>
      </div>
      <div className={styles['fieldPair']}>
        <div className={styles['field']}>
          <span className={styles['fieldLabel']}>{t('customApi')}</span>
          <select
            className={`${styles['input']} ${styles['selectInput']}`}
            value={protocol}
            aria-label={t('customApi')}
            disabled={profileDisabled}
            onChange={(event) => { setProtocol(event.target.value) }}
          >
            {protocols.map(choice => <option key={choice} value={choice}>{protocolLabel(t, choice)}</option>)}
          </select>
        </div>
        <div className={styles['field']}>
          <span className={styles['fieldLabel']}>{t('baseUrl')}</span>
          <input
            className={styles['input']}
            type="text"
            value={baseURL}
            placeholder={t(BASE_URL_PLACEHOLDERS[protocol] ?? 'customBaseUrlPlaceholder')}
            aria-label={t('baseUrl')}
            aria-invalid={baseUrlInvalid || reported('baseURL')}
            disabled={profileDisabled}
            onChange={(event) => { setBaseURL(event.target.value) }}
          />
          {baseUrlInvalid ? <p className={styles['error']}>{t('customBaseUrlInvalid')}</p> : null}
          {/* An address of spaces alone is already reported as no valid URL. */}
          {reported('baseURL') && !baseUrlInvalid ? <p className={styles['error']}>{t('customNeedsBaseUrl')}</p> : null}
        </div>
      </div>
      <div className={styles['field']}>
        <span className={styles['fieldLabel']}>{t('keyInput')}</span>
        <KeysInput
          value={keyDraft}
          multiple
          invalid={keyFailure !== undefined && (!keyMissing || reported('key'))}
          required={protocolNeedsKey(protocol)}
          t={t}
          disabled={disabled}
          onChange={setKeyDraft}
        />
        {/* A create card has no stored key to keep, so the blank case says
            what a blank field means here instead: this route may authenticate
            through the provider's own ambient discovery or OAuth. A key the
            protocol requires is a requirement still to meet, and a fault once
            a create was refused for it. */}
        {keyFailure !== undefined && <p className={styles[keyFailureStyle]}>{t(keyFailure === 'keyBlank' ? 'keyBlankNew' : keyFailure)}</p>}
        {keyFailure === undefined && keys.length < 2 && <p className={styles['advancedHint']}>{t('accountKeysHint')}</p>}
      </div>
      <ConnectionTest
        settingsNs={NS}
        request={draft}
        operations={operations}
        t={t}
        disabled={busy || normalizedBaseURL.length === 0 || baseUrlInvalid}
      />
      <ModelListEditor
        models={models}
        onChange={setModels}
        collapsible={false}
        attempt={refused.attempt}
        listFailure={reported('models') ? t('customNeedsModels') : undefined}
        reasoningLevels={reasoning.levels}
        reasoningLevelsOnly={reasoning.levelsOnly}
        probe={{
          settingsNs: NS,
          ...draft,
        }}
        probeBlocked={baseUrlInvalid
          ? 'customBaseUrlInvalid'
          : keyFailure === 'keyBlank' ? 'keyBlankNew' : keyFailure}
        operations={operations}
        t={t}
        disabled={profileDisabled}
      />
      <FoldSection title={t('customMore')} open={moreOpen} onToggle={setMoreOpen}>
        <div className={styles['field']}>
          <span className={styles['fieldLabel']}>{t('proxy')}</span>
          <ProxyField
            value={proxy}
            inheritLabel={t('proxyDefault')}
            passwordSaved={false}
            reported={refused.attempt > 0}
            t={t}
            disabled={profileDisabled}
            onChange={setProxy}
          />
        </div>
        <HeadersField value={headers} disabled={profileDisabled} t={t} onChange={changeHeaders} />
      </FoldSection>
      <EditorFooter
        t={t}
        busy={busy}
        sticky
        submitDisabled={disabled}
        submitLabelKey="create"
        submitBusyLabelKey="creating"
        onCancel={cancel}
        onSubmit={submit}
      >
        {failure !== undefined ? <p className={styles['error']}>{failure}</p> : null}
      </EditorFooter>
    </div>
  )
}
