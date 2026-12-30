/**
 * Extension areas of the providers page and its first-run step. Dispatch a provider's area by adapter namespace,
 * which may differ from the row's own settings namespace for standalone pi-ai rows. Keep the key space open to
 * routes declared at runtime.
 * @see [Extension slots](../../README.md#extension-slots)
 */

import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ProviderDirectoryEntry } from './store.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /**
     * One provider's adapter extension area, above the settings on the provider's own page and
     * dispatched with the serving adapter's namespace as `entryKey`. A provider that is not added
     * yet has the area too. The form that declares a custom provider has no directory row, so it
     * dispatches nothing until the provider is created. Without a registrant the area renders nothing.
     */
    'settings.models.provider-card': { kind: 'keyed'; scope: 'root'; owner: ProviderCardExtrasOwnerProps }
    /**
     * Ordered sections on the page of every configured provider, between its prompt cache and its models.
     * An entry renders a complete section, heading included. The page's save bar does not cover it, so an
     * entry stores its own changes. A provider that is not added yet has no such area.
     */
    'settings.models.provider-section': { kind: 'list'; scope: 'root'; owner: ProviderSectionOwnerProps }
    /** Optional account login choice before the credential editor. */
    'settings.models.sign-in': { kind: 'single'; scope: 'root'; owner: { complete: () => void; useApiKey: () => void } }
    /**
     * Ordered extension area below the list of providers and its sign-ins.
     * Without a registrant the area renders nothing.
     */
    'settings.models.footer': { kind: 'list'; scope: 'root'; owner: ModelsFooterOwnerProps }
  }
}

/** Owner share of one provider's extension area. */
export interface ProviderCardExtrasOwnerProps {
  /** The provider's directory row (route id, display name, settings address, live state). */
  provider: ProviderDirectoryEntry
  /** Whether any layer configures this provider (its profile resolves); `false` while the provider is not added yet. */
  configured: boolean
  /** Whether the api-key credential that the page uses for the provider is confirmed configured. */
  keyConfigured: boolean
}

/** Owner share of the section area on a configured provider's page. */
export interface ProviderSectionOwnerProps {
  /** The provider's directory row (route id, display name, settings address, live state). */
  provider: ProviderDirectoryEntry
  /** Whether the page accepts no writes. */
  readOnly: boolean
}

/** Owner share of the footer area (the page supplies nothing). */
export interface ModelsFooterOwnerProps {
  /** Marker field: footer owner props are intentionally empty. */
  children?: never
}
