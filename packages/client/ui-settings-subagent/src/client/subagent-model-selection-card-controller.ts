/** Staged editor for the Host-owned subagent default route and model allowlist. */

import type {
  ModelCatalog, ModelCatalogFailure, ModelCatalogModel, ModelProviderGroup,
} from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { SettingsFormScope, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Namespace of the Host-owned subagent model-selection preference. */
export const SUBAGENT_MODEL_SELECTION_NS = 'subagent-model-selection-settings'

/** One exact provider/model route stored as user authorization. */
export interface AllowedSubagentModel {
  provider: string
  model: string
}

/** Settings fields stored for subagent model selection. */
export interface SubagentModelSelectionSettings {
  /** Whether model-facing child route selection is authorized; each delegation reads the saved value. */
  enabled: boolean
  /** Exact child routes offered to newly composed top-level Sessions. */
  allowedModels: AllowedSubagentModel[]
  /** Route for children started without route fields; omission inherits the parent route. */
  defaultModel?: AllowedSubagentModel
}

/** Label an adapter attaches to a model, in the current UI language. */
export interface SubagentModelBadge {
  text: string
  tone: NonNullable<ModelCatalogModel['badge']>['tone']
}

/** One catalog row joined with a stored route that may no longer be advertised. */
export interface SubagentModelCandidate extends AllowedSubagentModel {
  /** Stable opaque identity used only for lookup. */
  key: string
  /** Adapter-owned provider display name. */
  providerName: string
  /** Adapter-owned model display name. */
  modelName: string
  /** Whether the current adapter catalog advertises this exact route. */
  available: boolean
  /** Whether the adapter lists reasoning efforts for this route. */
  reasoning: boolean
  /** Whether the adapter lists image input for this route. */
  images: boolean
  /** Model maker as models.dev names it; absent when unknown. */
  vendor?: string
  /** Adapter-owned description, matched by the search. */
  description?: string
  badge?: SubagentModelBadge
}

/** State rendered by the staged allowlist card. */
export interface SubagentModelSelectionCardState extends SettingsFormShell {
  /** Whether the draft enables model-facing child route selection. */
  enabled: boolean
  /** Live catalog joined with stored routes; the same array until the catalog, the language, or the retained routes change. */
  candidates: readonly SubagentModelCandidate[]
  /** Keys of the routes the current draft authorizes. */
  selectedKeys: ReadonlySet<string>
  /** Keys of the routes the Host stores. */
  savedKeys: ReadonlySet<string>
  /** Changes when a draft is dropped or lands and when the stored routes change, so a view can forget steps taken on the previous draft. */
  draftGeneration: number
  /** Live catalog joined with the stored default route. */
  defaultCandidates: readonly SubagentModelCandidate[]
  /** Key of the draft default route, or undefined to inherit the parent route. */
  defaultKey: string | undefined
  /** Adapter-directory request state. */
  catalogStatus: ModelCatalogState['status']
  /** Whether this Host generation answered a catalog, which stays shown while a refresh runs or fails. */
  catalogLoaded: boolean
  /** Providers whose own catalog request failed. */
  catalogFailures: readonly ModelCatalogFailure[]
  /** Whether a newer Host revision invalidated the current draft. */
  conflicted: boolean
}

/** The model catalog the chat model menu shows, as the `modelDirectories` service shares it. */
export interface SubagentModelDirectory {
  /** Current catalog and load state; the service refreshes it whenever a Host model input changes. */
  readonly catalogState: ObservableSnapshot<ModelCatalogState>
  /** Request the catalog again. */
  refreshCatalog: () => Promise<void>
  /** Order and name provider groups as the chat model menu does. */
  pickerGroups: (groups: readonly ModelProviderGroup[]) => readonly ModelProviderGroup[]
  /** Read a localized catalog text in the current UI language. */
  resolveText: (text: NonNullable<ModelCatalogModel['badge']>['text']) => string
}

/** Registration-side face for the subagent model-selection card. */
export interface SubagentModelSelectionCardFace {
  hooks: {
    /** Card snapshot bound by the renderer as useSubagentModelSelectionCard. */
    subagentModelSelectionCard: SnapshotStore<SubagentModelSelectionCardState>
  }
  /** Stage the enabled state. */
  toggleEnabled: () => void
  /** Stage the complete set of allowed routes by candidate key; keys without a candidate are ignored. */
  selectModels: (keys: ReadonlySet<string>) => void
  /** Stage the default route by candidate key, or undefined to inherit the parent route. */
  selectDefault: (key: string | undefined) => void
  /** Retry the adapter directory. */
  retryCatalog: () => void
  /** Persist the switch and exact routes as one revision-fenced mutation. */
  save: () => void
  /** Drop the staged enabled state and route choices. */
  discard: () => void
}

/**
 * Stable identity for one exact route; callers resolve it by lookup and never parse it.
 * @param route - Provider/model route to identify.
 * @returns Opaque key for lookup within the card.
 */
export function subagentModelKey(route: AllowedSubagentModel): string {
  return `${route.provider}\0${route.model}`
}

/**
 * Join live adapter metadata with stored routes that remain removable after disappearance.
 * @param groups - Current model directory grouped by provider.
 * @param stored - Routes that stay listed without an adapter that advertises them.
 * @param resolveText - Reader of localized catalog text.
 * @returns Candidate rows for the card.
 */
export function subagentModelCandidates(
  groups: readonly ModelProviderGroup[],
  stored: readonly AllowedSubagentModel[],
  resolveText: SubagentModelDirectory['resolveText'],
): SubagentModelCandidate[] {
  const storedByKey = new Map(stored.map(route => [subagentModelKey(route), route]))
  const candidates = groups.flatMap(group => group.models.map((model): SubagentModelCandidate => {
    const route = { provider: group.id, model: model.id }
    const key = subagentModelKey(route)
    storedByKey.delete(key)
    return {
      ...route,
      key,
      providerName: group.name,
      modelName: model.name,
      available: true,
      reasoning: model.reasoning !== undefined && model.reasoning.efforts.length > 0,
      images: model.inputModalities?.includes('image') ?? false,
      ...model.vendor === undefined ? {} : { vendor: model.vendor },
      ...model.description === undefined ? {} : { description: model.description },
      ...model.badge === undefined ? {} : { badge: { text: resolveText(model.badge.text), tone: model.badge.tone } },
    }
  }))
  for (const [key, route] of storedByKey) {
    candidates.push({
      provider: route.provider,
      model: route.model,
      key,
      providerName: route.provider,
      modelName: route.model,
      available: false,
      reasoning: false,
      images: false,
    })
  }
  return candidates
}

/** The groups and failures of one catalog under the names the chat model menu shows. */
interface NamedCatalog {
  readonly source: ModelCatalog | null
  readonly groups: readonly ModelProviderGroup[]
  readonly failures: readonly ModelCatalogFailure[]
}

/** One computed list and the text its inputs produced. */
interface CandidateMemo {
  readonly catalog: NamedCatalog
  readonly retained: string
  readonly candidates: readonly SubagentModelCandidate[]
}

function sameKeys(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every(key => right.has(key))
}

function sameDefault(left: AllowedSubagentModel | undefined, right: AllowedSubagentModel | undefined): boolean {
  return left === undefined || right === undefined
    ? left === right
    : subagentModelKey(left) === subagentModelKey(right)
}

function sameRoutes(left: readonly AllowedSubagentModel[], right: readonly AllowedSubagentModel[]): boolean {
  if (left.length !== right.length) return false
  const rightKeys = new Set(right.map(subagentModelKey))
  return left.every(route => rightKeys.has(subagentModelKey(route)))
}

/** Bridges one configuration form and the shared model catalog onto a staged card. */
export class SubagentModelSelectionCardController {
  private named: NamedCatalog | undefined
  private listed: CandidateMemo | undefined
  private savedKeys: ReadonlySet<string> = new Set()
  private draftGeneration = 0
  private draftEnabled: boolean | undefined
  private draftRoutes: Map<string, AllowedSubagentModel> | undefined
  private draftDefault: AllowedSubagentModel | undefined
  private draftRevision: number | undefined
  private saving = false
  private failed = false
  private conflicted = false
  private disposed = false
  private saveGeneration = 0
  private readonly store: SnapshotStore<SubagentModelSelectionCardState>
  private readonly unsubscribe: readonly (() => void)[]

  /**
   * @param scope - bound `subagent-model-selection` configuration form.
   * @param directory - the model catalog shared with the chat model menu.
   */
  constructor(
    private readonly scope: SettingsFormScope<SubagentModelSelectionSettings>,
    private readonly directory: SubagentModelDirectory,
  ) {
    this.adoptSaved()
    this.store = createSnapshotStore(this.projection())
    this.unsubscribe = [scope.subscribe(() => {
      if (!this.saving && this.draftRoutes !== undefined
        && this.scope.getSnapshot().revision !== this.draftRevision) {
        if (this.matchesHost()) this.clearDraft()
        else this.conflicted = true
      }
      this.adoptSaved()
      this.publish()
    }), directory.catalogState.subscribe(() => { this.publish() })]
  }

  /** Stop observing settings and suppress late directory/write settlements. */
  dispose(): void {
    this.disposed = true
    this.saveGeneration += 1
    for (const unsubscribe of this.unsubscribe) unsubscribe()
  }

  /**
   * Build the renderer face for this card.
   * @returns The snapshot and staged card actions injected into the renderer.
   */
  inject(): SubagentModelSelectionCardFace {
    return {
      hooks: { subagentModelSelectionCard: this.store },
      toggleEnabled: () => { this.toggleEnabled() },
      selectModels: (keys) => { this.selectModels(keys) },
      selectDefault: (key) => { this.selectDefault(key) },
      retryCatalog: () => { void this.directory.refreshCatalog() },
      save: () => { void this.save() },
      discard: () => { this.discard() },
    }
  }

  private currentRoutes(): AllowedSubagentModel[] {
    return this.scope.getSnapshot().value?.allowedModels.map(route => ({ ...route })) ?? []
  }

  private currentDefault(): AllowedSubagentModel | undefined {
    const route = this.scope.getSnapshot().value?.defaultModel
    return route === undefined ? undefined : { provider: route.provider, model: route.model }
  }

  private desiredDefault(): AllowedSubagentModel | undefined {
    return this.draftRoutes === undefined ? this.currentDefault() : this.draftDefault
  }

  private matchesHost(): boolean {
    return this.currentEnabled() === this.enabled()
      && sameRoutes(this.currentRoutes(), this.desiredRoutes())
      && sameDefault(this.currentDefault(), this.desiredDefault())
  }

  /** Record the stored routes; a different set starts a new generation. */
  private adoptSaved(): void {
    const saved = new Set(this.currentRoutes().map(subagentModelKey))
    if (sameKeys(saved, this.savedKeys)) return
    this.savedKeys = saved
    this.draftGeneration += 1
  }

  private currentEnabled(): boolean {
    return this.scope.getSnapshot().value?.enabled ?? false
  }

  private selected(): Set<string> {
    return new Set(this.draftRoutes?.keys() ?? this.savedKeys)
  }

  private enabled(): boolean {
    return this.draftEnabled ?? this.currentEnabled()
  }

  private beginDraft(): Map<string, AllowedSubagentModel> {
    if (this.draftRoutes === undefined) {
      const snapshot = this.scope.getSnapshot()
      this.draftEnabled = snapshot.value?.enabled ?? false
      this.draftRoutes = new Map(
        snapshot.value?.allowedModels.map(route => [subagentModelKey(route), { ...route }]) ?? [],
      )
      this.draftDefault = this.currentDefault()
      this.draftRevision = snapshot.revision
    }
    return this.draftRoutes
  }

  private toggleEnabled(): void {
    const snapshot = this.scope.getSnapshot()
    if (this.disposed || snapshot.status !== 'ready' || !snapshot.writable || this.saving) return
    this.beginDraft()
    this.draftEnabled = !this.draftEnabled
    this.failed = false
    this.publish()
  }

  private selectDefault(key: string | undefined): void {
    const snapshot = this.scope.getSnapshot()
    if (this.disposed || snapshot.status !== 'ready' || !snapshot.writable || this.saving) return
    const candidate = key === undefined ? undefined : this.defaultCandidates().find(candidate => candidate.key === key)
    if (key !== undefined && candidate === undefined) return
    this.beginDraft()
    this.draftDefault = candidate === undefined ? undefined : { provider: candidate.provider, model: candidate.model }
    this.failed = false
    this.publish()
  }

  private selectModels(keys: ReadonlySet<string>): void {
    if (this.disposed || !this.enabled() || this.saving || !this.scope.getSnapshot().writable) return
    const candidates = this.candidates()
    const routes = this.beginDraft()
    for (const { key, provider, model } of candidates) {
      if (!keys.has(key)) routes.delete(key)
      else if (!routes.has(key)) routes.set(key, { provider, model })
    }
    this.failed = false
    this.publish()
  }

  private clearDraft(): void {
    this.draftEnabled = undefined
    this.draftRoutes = undefined
    this.draftDefault = undefined
    this.draftRevision = undefined
    this.draftGeneration += 1
    this.failed = false
    this.conflicted = false
  }

  private discard(): void {
    if (this.saving) return
    this.clearDraft()
    this.publish()
  }

  /** The catalog under its displayed names, recomputed only for another catalog or language. */
  private namedCatalog(): NamedCatalog {
    const source = this.directory.catalogState.getSnapshot().value
    if (this.named === undefined || this.named.source !== source) {
      const failures = source?.failures ?? []
      const names = new Map(this.directory.pickerGroups(failures.map(({ id, name }) => ({ id, name, models: [] })))
        .map(group => [group.id, group.name]))
      this.named = {
        source,
        groups: this.directory.pickerGroups(source?.groups ?? []),
        failures: failures.map(failure => ({ ...failure, name: names.get(failure.id) ?? failure.name })),
      }
    }
    return this.named
  }

  private candidates(): readonly SubagentModelCandidate[] {
    const catalog = this.namedCatalog()
    const retained = new Map(this.currentRoutes().map(route => [subagentModelKey(route), route]))
    for (const [key, route] of this.draftRoutes ?? []) retained.set(key, route)
    for (const { id, models } of catalog.groups) {
      for (const model of models) retained.delete(subagentModelKey({ provider: id, model: model.id }))
    }
    const missing = [...retained]
    const identity = JSON.stringify(missing.map(([key]) => key))
    if (this.listed?.catalog !== catalog || this.listed.retained !== identity) {
      this.listed = {
        catalog,
        retained: identity,
        candidates: subagentModelCandidates(catalog.groups, missing.map(([, route]) => route), this.directory.resolveText),
      }
    }
    return this.listed.candidates
  }

  private defaultCandidates(): SubagentModelCandidate[] {
    const retained = new Map<string, AllowedSubagentModel>()
    for (const route of [this.currentDefault(), this.desiredDefault()]) {
      if (route !== undefined) retained.set(subagentModelKey(route), route)
    }
    return subagentModelCandidates(this.namedCatalog().groups, [...retained.values()], this.directory.resolveText)
  }

  private desiredRoutes(): AllowedSubagentModel[] {
    return [...this.draftRoutes?.values() ?? this.currentRoutes()].map(route => ({ ...route }))
  }

  private async save(): Promise<void> {
    const snapshot = this.scope.getSnapshot()
    const desiredEnabled = this.enabled()
    const desired = this.desiredRoutes()
    const desiredDefault = this.desiredDefault()
    if (this.disposed || snapshot.status !== 'ready' || !snapshot.writable || this.saving
      || this.matchesHost() || (desiredEnabled && desired.length === 0)) return
    if (this.draftRoutes !== undefined && snapshot.revision !== this.draftRevision) {
      this.conflicted = true
      this.publish()
      return
    }
    const generation = this.saveGeneration
    this.saving = true
    this.failed = false
    this.conflicted = false
    this.publish()
    await this.scope.mutate([
      { op: 'set', path: ['enabled'], value: desiredEnabled },
      {
        op: 'set',
        path: ['allowedModels'],
        value: desired.map(route => ({ provider: route.provider, model: route.model })),
      },
      ...sameDefault(this.currentDefault(), desiredDefault)
        ? []
        : [desiredDefault === undefined
          ? { op: 'unset' as const, path: ['defaultModel'] }
          : { op: 'set' as const, path: ['defaultModel'], value: { ...desiredDefault } }],
    ], this.draftRevision)
    if (generation !== this.saveGeneration) return
    const landed = this.matchesHost()
    this.saving = false
    this.failed = !landed
    if (landed) this.clearDraft()
    this.publish()
  }

  /** Name providers and badges again after the UI language changes. */
  relabel(): void {
    this.named = undefined
    this.publish()
  }

  /** Drop drafts of the previous Host generation; the shared catalog reloads by itself. */
  resetConnection(): void {
    if (this.disposed) return
    this.saveGeneration += 1
    this.saving = false
    this.clearDraft()
    this.publish()
  }

  private projection(): SubagentModelSelectionCardState {
    const snapshot = this.scope.getSnapshot()
    const desired = this.desiredRoutes()
    const desiredDefault = this.desiredDefault()
    const enabled = this.enabled()
    const { status, value } = this.directory.catalogState.getSnapshot()
    return {
      available: snapshot.status === 'ready',
      writable: snapshot.writable,
      dirty: !this.matchesHost(),
      invalid: enabled && desired.length === 0,
      saving: this.saving,
      failed: this.failed,
      enabled,
      candidates: this.candidates(),
      selectedKeys: this.selected(),
      savedKeys: this.savedKeys,
      draftGeneration: this.draftGeneration,
      defaultCandidates: this.defaultCandidates(),
      defaultKey: desiredDefault === undefined ? undefined : subagentModelKey(desiredDefault),
      catalogStatus: status,
      catalogLoaded: value !== null,
      catalogFailures: this.namedCatalog().failures,
      conflicted: this.conflicted,
    }
  }

  private publish(): void {
    this.store.set(this.projection())
  }
}
