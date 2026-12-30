/**
 * Browser state of the stored groups: the accepted settings-form value, overlaid by the latest queued edit until
 * the Host settles it, so consecutive edits build on each other instead of on a stale Host value.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { WorkspaceGroupId, WorkspaceGroupView } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceGroupingConfig, WorkspaceGroupRecord } from '../types.ts'
import { normalizeGroups } from '../groups.ts'

/** Accepted settings value of the plugin's namespace, as the browser receives it. */
export type GroupingSettings = { [K in keyof WorkspaceGroupingConfig]: WorkspaceGroupRecord[] }

/** Groups the browser shows and whether the page can edit them. */
export interface GroupingState {
  /** Stored groups with the latest queued edit applied. */
  readonly records: readonly WorkspaceGroupRecord[]
  /** The same groups with branded identities, as the Workspace browser reads them. */
  readonly groups: readonly WorkspaceGroupView[]
  /** The Host served the namespace and accepts writes. */
  readonly editable: boolean
  /** The Host has not answered yet. */
  readonly loading: boolean
}

/** A Host refusal of a group edit; the shown groups return to the Host's value. */
export class GroupingWriteError extends Error {
  override readonly name = 'GroupingWriteError'
}

function viewOf(record: WorkspaceGroupRecord, confirmed: boolean): WorkspaceGroupView {
  return {
    id: brandString<WorkspaceGroupId>(record.id),
    title: record.title,
    collaboration: confirmed && record.collaboration,
    workspaceIds: record.workspaceIds.map(id => brandString<WorkspaceId>(id)),
    sessionIds: record.sessionIds.map(id => brandString<SessionId>(id)),
  }
}

/** Stored groups and their serialized edits. */
export class GroupingModel {
  private readonly store: SnapshotStore<GroupingState>
  private pending: { readonly records: WorkspaceGroupRecord[]; readonly seq: number } | undefined
  private seq = 0

  /** Current groups; the reference changes only when the groups or their editability do. */
  readonly state: ObservableSnapshot<GroupingState>
  /** Current groups in the Workspace browser's form. */
  readonly groups: ObservableSnapshot<readonly WorkspaceGroupView[]>

  /**
   * @param form - the plugin's settings form.
   */
  constructor(private readonly form: ConfigForm<GroupingSettings>) {
    this.store = createSnapshotStore<GroupingState>(this.compute(), { flush: 'sync' })
    this.state = this.store
    this.groups = {
      getSnapshot: () => this.store.getSnapshot().groups,
      subscribe: listener => this.store.subscribe(listener),
    }
  }

  /**
   * Follow the settings form until the returned disposer runs.
   * @returns the disposer.
   */
  start(): () => void {
    this.publish()
    return this.form.subscribe(() => { this.publish() })
  }

  /**
   * Queue one edit computed from the current groups, including earlier queued edits.
   * @param change - pure edit of the group list.
   * @returns settlement once the Host stored the edit.
   * @throws GroupingWriteError when the Host refused the edit; transport failures reject unchanged.
   */
  async edit(change: (records: readonly WorkspaceGroupRecord[]) => WorkspaceGroupRecord[]): Promise<void> {
    const records = normalizeGroups(change(this.store.getSnapshot().records))
    const seq = ++this.seq
    this.pending = { records, seq }
    this.publish()
    let accepted: boolean
    try {
      accepted = await this.form.set('groups', records)
    } finally {
      this.settle(seq)
    }
    if (!accepted) throw new GroupingWriteError('The Host did not save the Workspace group change')
  }

  /** Drop the queued edit once its own write settled, unless a later edit replaced it. */
  private settle(seq: number): void {
    if (this.pending?.seq !== seq) return
    this.pending = undefined
    this.publish()
  }

  private compute(): GroupingState {
    const snapshot = this.form.getSnapshot()
    const records = this.pending?.records ?? normalizeGroups(snapshot.value?.groups ?? [])
    // 侧栏可以预览成员移动，委派摘要只能使用 Host 确认的成员关系。
    const confirmed = this.pending === undefined && snapshot.status === 'ready'
    return {
      records,
      groups: records.map(record => viewOf(record, confirmed)),
      editable: snapshot.status === 'ready' && snapshot.writable,
      loading: snapshot.status === 'loading',
    }
  }

  private publish(): void {
    const previous = this.store.getSnapshot()
    const next = this.compute()
    if (previous.editable === next.editable && previous.loading === next.loading
      && previous.groups.every((group, index) => group.collaboration === next.groups[index]?.collaboration)
      && JSON.stringify(previous.records) === JSON.stringify(next.records)) return
    this.store.set(next)
  }
}
