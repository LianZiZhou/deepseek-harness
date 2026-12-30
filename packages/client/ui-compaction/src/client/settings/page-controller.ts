/** The compaction page's staged form over the `compaction-control` settings namespace. */

import type { CompactionControlSettings, CompactionDisplay } from '@deepseek-ai/dsh-compaction-control/types'
import { parseCompactAt } from '@deepseek-ai/dsh-compaction/compact-at'
import type { CompactionBalance } from '@deepseek-ai/dsh-compaction/control'
import { DEFAULT_COMPACTION_GUIDANCE } from '@deepseek-ai/dsh-compaction/instruction'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  SettingsFormModel, settingsBooleanField,
  type SettingsFieldSpec, type SettingsFieldState, type SettingsFieldWrite, type SettingsFormActions, type SettingsFormScope,
  type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { COMPACTION_DISPLAYS } from '../contract/progress.ts'
import { DEFAULT_BALANCE, type BalanceChoice } from './balance/presets.ts'
import type { ModelCatalogState, SummaryModelCatalog } from './model-catalog.ts'
import { MAX_PROMPT_LENGTH } from './prompt-templates.ts'
import { isBlank, ownSizes, stageSizes, withSizeEdit, type OwnSize, type ProviderSizes, type StagedSizes } from './sizes.ts'

/** Settings namespace the Host's compaction preferences are mounted under. */
export const COMPACTION_NS = 'compaction-control'

/** Draft of the sizes while none is changed. */
const NO_SIZE_EDITS = '[]'

/** The model that writes summaries, as the page stages it. */
export interface SummaryModelChoice {
  readonly provider: string
  readonly model: string
}

/** What the page renders. */
export interface CompactionPageState extends SettingsFormShell {
  /** Size for models without one of their own; blank keeps the shipped policy. */
  compactAt: SettingsFieldState
  /** Every provider and model with a size of its own. */
  sizes: readonly OwnSize[]
  /** What stays after a compaction, and what that costs. */
  balance: CompactionBalance
  /** Absent while the conversation's own model writes summaries. */
  summaryModel?: SummaryModelChoice
  /** Reasoning effort of the summary model; blank uses the model's default. */
  summaryEffort: string
  /** `'true'` while a failed summary is repeated on the conversation's own model. */
  summaryFallback: SettingsFieldState
  /** The prompt in effect: the shipped one while the settings store none. */
  prompt: SettingsFieldState
  /** How a running compaction is shown. */
  display: CompactionDisplay
}

/** The registration-side face the page's slot entry injects. */
export interface CompactionPageFace extends Pick<SettingsFormActions, 'save' | 'discard'> {
  hooks: {
    /** Page snapshot bound by the renderer as useCompactionPage. */
    compactionPage: SnapshotStore<CompactionPageState>
    /** Model catalog bound by the renderer as useModelCatalog. */
    modelCatalog: SnapshotStore<ModelCatalogState>
  }
  /** Stage the size for models without one of their own. */
  editCompactAt: (value: string) => void
  /** Stage a provider's or a model's own size; `''` removes it. */
  editSize: (provider: string, model: string | undefined, value: string) => void
  /** Stage some of what stays after a compaction, with the size for models without one of their own. */
  editBalance: (choice: Partial<BalanceChoice>) => void
  /** Stage the model that writes summaries; `undefined` returns to the conversation's own model. */
  editSummaryModel: (choice: SummaryModelChoice | undefined) => void
  /** Stage the summary model's reasoning effort; `''` uses the model's default. */
  editSummaryEffort: (effort: string) => void
  /** Stage whether a failed summary is repeated on the conversation's own model, as `'true'` or `'false'`. */
  editSummaryFallback: (text: string) => void
  /** Stage the prompt. */
  editPrompt: (text: string) => void
  /** Stage how a running compaction is shown. */
  editDisplay: (display: CompactionDisplay) => void
  /** Read the model catalog when the page is first shown. */
  ensureCatalog: () => void
  /** Read the model catalog again after a failure. */
  retryCatalog: () => void
}

/** Read a stored display; the form holds none until the Host answered, and then the first one stands in. */
function displayOf(text: string): CompactionDisplay {
  return COMPACTION_DISPLAYS.find(display => display === text) ?? COMPACTION_DISPLAYS[0]
}

/** Read the balance the form holds; it holds none until the Host answered, and then the shipped one stands in. */
function balanceOf(field: (name: keyof CompactionBalance) => string): CompactionBalance {
  const amount = <Amount extends string>(name: keyof CompactionBalance, amounts: readonly Amount[], fallback: Amount): Amount =>
    amounts.find(candidate => candidate === field(name)) ?? fallback
  return {
    keepRecent: amount('keepRecent', ['none', 'less', 'standard'], DEFAULT_BALANCE.keepRecent),
    keepUserMessages: amount('keepUserMessages', ['less', 'standard', 'more'], DEFAULT_BALANCE.keepUserMessages),
    background: field('background') !== 'false',
    trimToolResults: field('trimToolResults') !== 'false',
  }
}

/** Read an object field of a settings layer. */
function layerField(layer: unknown, field: string): unknown {
  return typeof layer === 'object' && layer !== null ? (layer as Record<string, unknown>)[field] : undefined
}

/** Bridges the `compaction-control` scope onto the page's staged form. */
export class CompactionPageController {
  private readonly form: SettingsFormModel<CompactionControlSettings>
  private readonly store: SnapshotStore<CompactionPageState>

  /**
   * @param scope - the bound settings scope of the `compaction-control` namespace.
   * @param catalog - the models a summary can be written with.
   */
  constructor(
    private readonly scope: SettingsFormScope<CompactionControlSettings>,
    private readonly catalog: SummaryModelCatalog,
  ) {
    this.form = new SettingsFormModel(scope, [
      this.choice('compactAt', text => parseCompactAt(text) !== null),
      this.choice('summaryProvider'),
      this.choice('summaryModel'),
      this.choice('summaryEffort'),
      settingsBooleanField('summaryFallback'),
      {
        field: 'prompt',
        // The page always shows the prompt in effect, so the shipped one can be read and edited.
        format: value => isBlank(value) ? DEFAULT_COMPACTION_GUIDANCE : value as string,
        parse: (text) => {
          const value = text.trim()
          if (value === '' || value === DEFAULT_COMPACTION_GUIDANCE) return this.clear('prompt')
          return value.length > MAX_PROMPT_LENGTH ? undefined : { kind: 'set', value }
        },
      },
      this.choice('keepRecent'),
      this.choice('keepUserMessages'),
      settingsBooleanField('background'),
      settingsBooleanField('trimToolResults'),
      this.choice('display'),
      {
        field: 'providers',
        // The draft lists the changed sizes only, so the sizes that a provider page or another client stores meanwhile stay.
        format: () => NO_SIZE_EDITS,
        parse: text => ({ kind: 'members', members: this.stagedSizes(text).members }),
      },
    ])
    this.store = this.form.bind(() => this.projection())
  }

  /** The write that stores no choice: clearing a field would bring back a value the deployment sets. */
  private clear(field: string): SettingsFieldWrite {
    return isBlank(layerField(this.scope.getSnapshot().base, field)) ? { kind: 'clear' } : { kind: 'set', value: '' }
  }

  /** A text field whose blank value means no choice. */
  private choice(field: string, accepts: (text: string) => boolean = () => true): SettingsFieldSpec {
    return {
      field,
      format: value => typeof value === 'string' ? value : '',
      parse: (text) => {
        const value = text.trim()
        if (value === '') return this.clear(field)
        return accepts(value) ? { kind: 'set', value } : undefined
      },
    }
  }

  /** The accepted sizes, before any unsaved change. */
  private storedSizes(): ProviderSizes {
    return this.scope.getSnapshot().value?.providers ?? {}
  }

  /** Lay the size changes of a draft over the accepted sizes. */
  private stagedSizes(text: string): StagedSizes {
    return stageSizes(this.storedSizes(), this.scope.getSnapshot().base, JSON.parse(text) as OwnSize[])
  }

  private editSize(provider: string, model: string | undefined, value: string): void {
    const edits = JSON.parse(this.form.field('providers').text) as OwnSize[]
    const edit: OwnSize = { provider, ...model === undefined ? {} : { model }, value }
    this.form.actions().edit('providers', JSON.stringify(withSizeEdit(edits, this.storedSizes(), edit)))
  }

  private projection(): CompactionPageState {
    const provider = this.form.field('summaryProvider').text
    const model = this.form.field('summaryModel').text
    return {
      ...this.form.shell(),
      compactAt: this.form.field('compactAt'),
      sizes: ownSizes(this.stagedSizes(this.form.field('providers').text).providers),
      balance: balanceOf(name => this.form.field(name).text),
      ...provider === '' || model === '' ? {} : { summaryModel: { provider, model } },
      summaryEffort: this.form.field('summaryEffort').text,
      summaryFallback: this.form.field('summaryFallback'),
      prompt: this.form.field('prompt'),
      display: displayOf(this.form.field('display').text),
    }
  }

  /**
   * Build the face the page's slot registration injects.
   * @returns the page's snapshots and actions.
   */
  inject(): CompactionPageFace {
    const { edit, save, discard } = this.form.actions()
    return {
      hooks: { compactionPage: this.store, modelCatalog: this.catalog.store },
      save,
      discard,
      editCompactAt: (value) => { edit('compactAt', value) },
      editSize: (provider, model, value) => { this.editSize(provider, model, value) },
      editBalance: (choice) => {
        for (const [field, value] of Object.entries(choice)) edit(field, String(value))
      },
      editSummaryModel: (choice) => {
        edit('summaryProvider', choice?.provider ?? '')
        edit('summaryModel', choice?.model ?? '')
        // Efforts belong to one model, so another model starts from its own default.
        edit('summaryEffort', '')
      },
      editSummaryEffort: (effort) => { edit('summaryEffort', effort) },
      editSummaryFallback: (text) => { edit('summaryFallback', text) },
      editPrompt: (text) => { edit('prompt', text) },
      editDisplay: (display) => { edit('display', display) },
      ensureCatalog: () => { this.catalog.ensure() },
      retryCatalog: () => { this.catalog.retry() },
    }
  }

  /** Release accepted-value subscriptions. */
  dispose(): void { this.form.dispose() }
}
