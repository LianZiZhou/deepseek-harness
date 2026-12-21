import { describe, expect, it, onTestFinished } from 'vitest'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { WorkspaceGroupRecord } from '../src/types.ts'
import { type GroupingSettings, GroupingModel, GroupingWriteError } from '../src/client/model.ts'

interface FakeForm extends ConfigForm<GroupingSettings> {
  /** Replace the accepted value and notify listeners. */
  accept(groups: WorkspaceGroupRecord[]): void
  /** Settle the oldest queued write. */
  settle(accepted: boolean): void
  readonly writes: unknown[]
}

function fakeForm(initial: ConfigFormSnapshot<GroupingSettings>): FakeForm {
  let snapshot = initial
  const listeners = new Set<() => void>()
  const queue: ((accepted: boolean) => void)[] = []
  const writes: unknown[] = []
  return {
    writes,
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    set: (_field, value) => {
      writes.push(value)
      return new Promise<boolean>((resolve) => { queue.push(resolve) })
    },
    mutate: async () => false,
    unset: async () => false,
    accept(groups) {
      snapshot = { ...snapshot, status: 'ready', value: { groups } }
      for (const listener of listeners) listener()
    },
    settle(accepted) { queue.shift()?.(accepted) },
  }
}

const ready = (groups: WorkspaceGroupRecord[]): ConfigFormSnapshot<GroupingSettings> => ({
  status: 'ready', value: { groups }, base: undefined, user: undefined, revision: 1, writable: true,
})
const group = (id: string, workspaceIds: string[] = []): WorkspaceGroupRecord => ({
  id, title: id, collaboration: false, workspaceIds, sessionIds: [],
})

describe('GroupingModel', () => {
  it('follows the accepted value and brands nothing beyond the stored ids', () => {
    const form = fakeForm(ready([group('a', ['w1'])]))
    const model = new GroupingModel(form)
    onTestFinished(model.start())
    expect(model.state.getSnapshot()).toMatchObject({ editable: true, loading: false })
    expect(model.groups.getSnapshot()).toEqual([group('a', ['w1'])])
    form.accept([group('b')])
    expect(model.groups.getSnapshot().map(view => view.id)).toEqual(['b'])
  })

  it('only exposes collaboration on confirmed membership, including after a refused move', async () => {
    const enabled = { ...group('a', ['w1', 'w2']), collaboration: true }
    const form = fakeForm(ready([group('a', ['w1', 'w2'])]))
    const model = new GroupingModel(form)
    onTestFinished(model.start())
    const enable = model.edit(() => [enabled])
    expect(model.groups.getSnapshot()[0]?.collaboration).toBe(false)
    form.accept([enabled])
    form.settle(true)
    await enable
    expect(model.groups.getSnapshot()[0]?.collaboration).toBe(true)
    const move = model.edit(() => [{ ...enabled, workspaceIds: ['w1', 'w3'] }])
    expect(model.groups.getSnapshot()[0]?.collaboration).toBe(false)
    form.settle(false)
    await expect(move).rejects.toBeInstanceOf(GroupingWriteError)
    expect(model.groups.getSnapshot()[0]).toEqual(enabled)
  })

  it('builds a second edit on the first while the Host has not settled it', async () => {
    const form = fakeForm(ready([]))
    const model = new GroupingModel(form)
    onTestFinished(model.start())
    const first = model.edit(records => [...records, group('a')])
    const second = model.edit(records => [...records, group('b')])
    expect(model.state.getSnapshot().records.map(record => record.id)).toEqual(['a', 'b'])
    expect(form.writes.at(-1)).toEqual([group('a'), group('b')])
    form.settle(true)
    await first
    expect(model.state.getSnapshot().records.map(record => record.id)).toEqual(['a', 'b'])
    form.accept([group('a'), group('b')])
    form.settle(true)
    await second
    expect(model.state.getSnapshot().records.map(record => record.id)).toEqual(['a', 'b'])
  })

  it('returns to the Host value and rejects when the Host refuses the edit', async () => {
    const form = fakeForm(ready([group('a')]))
    const model = new GroupingModel(form)
    onTestFinished(model.start())
    const edit = model.edit(() => [])
    expect(model.state.getSnapshot().records).toEqual([])
    form.settle(false)
    await expect(edit).rejects.toBeInstanceOf(GroupingWriteError)
    expect(model.state.getSnapshot().records).toEqual([group('a')])
  })

  it('reports loading and a read-only Host', () => {
    const loading = new GroupingModel(fakeForm({ ...ready([]), status: 'loading', value: undefined }))
    expect(loading.state.getSnapshot()).toMatchObject({ loading: true, editable: false, records: [] })
    const readOnly = new GroupingModel(fakeForm({ ...ready([]), writable: false }))
    expect(readOnly.state.getSnapshot().editable).toBe(false)
  })

  it('normalizes duplicate members written by hand', () => {
    const model = new GroupingModel(fakeForm(ready([group('a', ['w1']), group('b', ['w1', 'w2'])])))
    expect(model.state.getSnapshot().records).toEqual([group('a', ['w1']), group('b', ['w2'])])
  })
})
