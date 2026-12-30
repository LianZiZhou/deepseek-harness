/** One provider as the page's editors address it: its identity in copy, its settings address, and its removal. */

import type { ReactNode } from 'react'
import type { LlmNativeAuth, LlmPromptCacheGroup } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelsOperations } from './operations.ts'
import { ProviderEditor, type ProviderEditorProps } from './ProviderEditor.tsx'
import { deriveKeyRef } from './key-ref.ts'
import { isPageRef } from './provider-accounts.ts'
import type { ModelsSettingsStore, ProviderRow } from './store.ts'

/** Provider identity shared by row actions and confirmation copy. */
export interface ProviderIdentity {
  /** Stable provider route id. */
  provider: string
  /** Human-facing provider name. */
  displayName: string
}

/** One existing row or dormant directory entry addressed by an editor action. */
export interface EditorTarget extends ProviderIdentity {
  settingsNs: string
  settingsPath: readonly string[]
  /** Writable credential identified under this page's conventional reference. */
  credentialRef?: string
  /** Writable credentials that this page stored for the provider's other accounts and proxies. */
  accountRefs?: readonly string[]
  /** The adapter reports this route as one it does not ship (see {@link ProviderEditorProps.declared}). */
  declared?: boolean
  /** The route's catalog endpoint (see {@link ProviderEditorProps.defaultBaseURL}). */
  defaultBaseURL?: string
  /** Environment used to construct an endpoint (see {@link ProviderEditorProps.baseURLEnv}). */
  baseURLEnv?: readonly string[]
  /** The route's native authentication (see {@link ProviderEditorProps.nativeAuth}). */
  nativeAuth?: LlmNativeAuth
  /** The route's prompt-cache lifetimes (see {@link ProviderEditorProps.promptCache}). */
  promptCache?: readonly LlmPromptCacheGroup[]
  /** The route's compatibility switches (see {@link ProviderEditorProps.compatSwitches}). */
  compatSwitches?: readonly string[]
}

/**
 * Address the editor of one directory row.
 * @param row - the joined provider row.
 * @returns the row's identity, settings address, and adapter-reported defaults.
 */
export function targetOf(row: ProviderRow): EditorTarget {
  const managedRef = deriveKeyRef(row.entry.provider)
  const credentialRef = row.apiKeyEnv === managedRef
    && row.credential?.configured === true
    && row.credential.writable
    ? managedRef
    : undefined
  const accountRefs = Object.entries(row.accountCredentials ?? {})
    .flatMap(([ref, info]) => info.configured && info.writable && isPageRef(row.entry.provider, ref) ? [ref] : [])
  return {
    provider: row.entry.provider,
    displayName: row.entry.displayName,
    settingsNs: row.entry.settingsNs,
    settingsPath: row.entry.settingsPath,
    ...credentialRef === undefined ? {} : { credentialRef },
    ...accountRefs.length === 0 ? {} : { accountRefs },
    // Only declared routes may expose route-owned fields.
    ...row.entry.declared === true ? { declared: true } : {},
    ...row.entry.defaultBaseURL === undefined ? {} : { defaultBaseURL: row.entry.defaultBaseURL },
    ...row.entry.baseURLEnv === undefined ? {} : { baseURLEnv: row.entry.baseURLEnv },
    ...row.entry.nativeAuth === undefined ? {} : { nativeAuth: row.entry.nativeAuth },
    ...row.entry.promptCache === undefined ? {} : { promptCache: row.entry.promptCache },
    ...row.entry.compatSwitches === undefined ? {} : { compatSwitches: row.entry.compatSwitches },
  }
}

/**
 * Whether the reference the page would use for a provider holds a key: the `apiKeyEnv` its profile names, or the
 * derived `<ROUTE>_API_KEY` while the profile names none, as on a provider that is not added yet.
 * @param row - the joined provider row.
 * @returns whether that credential is confirmed configured.
 */
export function keyConfiguredOf(row: ProviderRow): boolean {
  return row.apiKeyEnv !== undefined
    ? row.credential?.configured === true
    : row.derivedCredential?.configured === true
}

/** The directory facts and page callbacks {@link renderProviderEditor} takes. */
export interface ProviderEditorRenderProps extends Pick<
  ProviderEditorProps,
  | 'namespace' | 'schema' | 'operations' | 't' | 'readOnly' | 'onClose' | 'signIn' | 'runtime' | 'onDirtyChange' | 'kept'
  | 'autoFocusCredential' | 'sections'
> {
  target: EditorTarget
  row: ProviderRow
}

/** Whether a settings layer holds no field: an absent layer, or one without a key. */
function emptyLayer(layer: unknown): boolean {
  return typeof layer !== 'object' || layer === null || Object.keys(layer).length === 0
}

/**
 * Render the editor of one directory row.
 * @param props - the row with its editor target and namespace, and the owner's callbacks.
 * @returns the editor, remounted when the row's settings address changes.
 */
export function renderProviderEditor({ target, row, namespace, ...props }: ProviderEditorRenderProps): ReactNode {
  return (
    <ProviderEditor
      // A route's settings address changes when a provider row starts or stops serving it; a draft and
      // revision read at one address must not be written to the other.
      key={[target.settingsNs, ...target.settingsPath].join('\n')}
      provider={target.provider}
      settingsPath={target.settingsPath}
      adapterNs={row.adapterNs}
      {...target.declared === true ? { declared: true } : {}}
      {...target.defaultBaseURL === undefined ? {} : { defaultBaseURL: target.defaultBaseURL }}
      {...target.baseURLEnv === undefined ? {} : { baseURLEnv: target.baseURLEnv }}
      {...target.nativeAuth === undefined ? {} : { nativeAuth: target.nativeAuth }}
      {...target.promptCache === undefined ? {} : { promptCache: target.promptCache }}
      {...target.compatSwitches === undefined ? {} : { compatSwitches: target.compatSwitches }}
      {...row.credential === undefined ? {} : { credential: row.credential }}
      {...row.credentialChecks === undefined ? {} : { credentialChecks: row.credentialChecks }}
      // A provider row that the profile patch does not override runs with what its own layer gives it, so that is
      // what a cleared field returns to; it differs from the composed base when a layer after the profile adds the
      // row or sets its config.
      namespace={row.adapterNs !== namespace.ns && emptyLayer(namespace.user) ? { ...namespace, base: namespace.value } : namespace}
      {...props}
    />
  )
}

/** Stable visible and accessible identity for one provider target. */
export function providerTargetLabel(target: ProviderIdentity): string {
  return target.provider === target.displayName
    ? target.provider
    : `${target.displayName} (${target.provider})`
}

/** Replace the one provider placeholder in localized destructive-action copy. */
export function providerCopy(template: string, target: ProviderIdentity): string {
  return template.replace('{provider}', () => providerTargetLabel(target))
}

/**
 * Remove one user-added provider and its page-managed credential. Credential
 * removal comes first so a second-step failure leaves the provider row visible
 * and the whole operation safely retryable; both unsets are idempotent.
 * The settings removal names the profile rather than rebuilding its whole
 * namespace from a partial view.
 * @param operations - the page's Host operations.
 * @param controller - the page store to refresh.
 * @param target - the provider's settings address and optional managed credential.
 * @returns the failure message, or undefined once the write and reload landed.
 */
export async function removeProviderProfile(
  operations: ModelsOperations,
  controller: ModelsSettingsStore,
  target: { settingsNs: string; settingsPath: readonly string[]; credentialRef?: string; accountRefs?: readonly string[] },
): Promise<string | undefined> {
  for (const ref of [...target.credentialRef === undefined ? [] : [target.credentialRef], ...target.accountRefs ?? []]) {
    const credential = await operations.removeCredential(ref)
    if (credential !== undefined) return credential
  }
  const written = await operations.writeSettings(
    target.settingsNs,
    [{ op: 'unset', path: [...target.settingsPath] }],
    undefined,
  )
  if (written.kind !== 'written') return written.message
  await controller.load()
  return undefined
}
