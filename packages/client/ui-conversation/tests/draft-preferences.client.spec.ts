/** 两项草稿设置：跟随 Host，并把切换写回。 */
import { describe, expect, it, onTestFinished } from 'vitest'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { DraftPreferences } from '../src/client/drafts/preferences.ts'
import type { ConversationSettings } from '../src/submission-settings.ts'

function bench(values: Partial<ConversationSettings> = {}) {
  // Host 可能运行没有这些字段的旧版本，所以值可以缺省。
  const fields = {
    separateWorkspaceDrafts: createSnapshotStore<boolean | undefined>(values.separateWorkspaceDrafts),
    confirmDraftRemoval: createSnapshotStore<boolean | undefined>(values.confirmDraftRemoval),
  }
  const synced = (store: SnapshotStore<boolean | undefined>) => ({
    get: () => store.getSnapshot(), getSnapshot: () => store.getSnapshot(), subscribe: (listener: () => void) => store.subscribe(listener),
  })
  const form = stubConfigForm<ConversationSettings>()
  const preferences = new DraftPreferences({
    separateWorkspaceDrafts: synced(fields.separateWorkspaceDrafts), confirmDraftRemoval: synced(fields.confirmDraftRemoval),
  }, form.scope)
  const stop = preferences.start()
  onTestFinished(stop)
  return {
    form, preferences, stop,
    send: (separate: boolean, confirm: boolean) => {
      fields.separateWorkspaceDrafts.set(separate)
      fields.confirmDraftRemoval.set(confirm)
    },
    values: () => [preferences.separate.getSnapshot(), preferences.confirm.getSnapshot()],
  }
}

describe('DraftPreferences', () => {
  it('uses the defaults until the Host sends a value, then follows it', () => {
    const b = bench()
    expect(b.values()).toEqual([false, true])
    b.send(true, false)
    expect(b.values()).toEqual([true, false])
    b.stop()
    b.send(false, true)
    expect(b.values()).toEqual([true, false])
  })

  it('reads the values of the activation at once', () => {
    expect(bench({ separateWorkspaceDrafts: true, confirmDraftRemoval: false }).values()).toEqual([true, false])
  })

  it('applies a change before writing it', async () => {
    const b = bench()
    b.preferences.set('separateWorkspaceDrafts', true)
    b.preferences.set('confirmDraftRemoval', false)
    expect(b.values()).toEqual([true, false])
    expect(b.form.set.mock.calls).toEqual([['separateWorkspaceDrafts', true], ['confirmDraftRemoval', false]])
    await Promise.resolve()
    expect(b.preferences.failed.getSnapshot()).toBe(false)
  })

  it.each([
    ['is refused', () => Promise.resolve(false)],
    ['cannot be sent', () => Promise.reject(new Error('offline'))],
  ])('returns to the accepted value and reports it when the write %s', async (_label, answer) => {
    const b = bench()
    b.form.set.mockReturnValueOnce(answer())
    b.preferences.set('separateWorkspaceDrafts', true)
    await Promise.resolve()
    await Promise.resolve()
    expect(b.values()).toEqual([false, true])
    expect(b.preferences.failed.getSnapshot()).toBe(true)
    b.preferences.set('separateWorkspaceDrafts', true)
    expect(b.preferences.failed.getSnapshot()).toBe(false)
  })
})
