/**
 * The staged form model: what a draft shows before it is written, which wire
 * call a save reaches, and what happens to drafts the Host did not accept.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  SettingsFormModel, settingsBooleanField, settingsNumberField, settingsTextField,
  type SettingsFormPathOp, type SettingsFormScope, type SettingsFormScopeSnapshot,
} from '../src/client/index.ts'

interface StubScope<T> {
  scope: SettingsFormScope<T>
  mutate: ReturnType<typeof vi.fn<SettingsFormScope<T>['mutate']>>
  publish: (next: Partial<SettingsFormScopeSnapshot<T>>) => void
}

/** An in-memory scope: starts loading, records mutations, and lets the test publish Host acceptances. */
function stubScope<T>(): StubScope<T> {
  let snapshot: SettingsFormScopeSnapshot<T> = { status: 'loading', value: undefined, base: undefined, user: undefined, writable: false, revision: undefined }
  const listeners = new Set<() => void>()
  const mutate = vi.fn<SettingsFormScope<T>['mutate']>(() => Promise.resolve(true))
  const scope: SettingsFormScope<T> = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    mutate,
  }
  return { scope, mutate, publish: (next) => { snapshot = { ...snapshot, ...next }; for (const listener of listeners) listener() } }
}

/** Make the stub behave like a Host that accepts every write. */
function acceptWrites<T>(host: StubScope<T>): void {
  const section = (): Record<string, unknown> => ({ ...host.scope.getSnapshot().value as object })
  const layer = (): Record<string, unknown> => ({ ...host.scope.getSnapshot().user as object })
  host.mutate.mockImplementation((ops: readonly SettingsFormPathOp[]) => {
    const value = { ...section() }
    const user = { ...layer() }
    for (const op of ops) {
      const field = op.path[0]!
      if (op.op === 'set') {
        value[field] = op.value
        user[field] = op.value
      } else {
        Reflect.deleteProperty(user, field)
        value[field] = (host.scope.getSnapshot().base as Record<string, unknown> | undefined)?.[field]
      }
    }
    host.publish({ value: value as T, user })
    return Promise.resolve(true)
  })
}

describe('SettingsFormModel', () => {
  function form() {
    const host = stubScope<Record<string, unknown>>()
    const subject = new SettingsFormModel(host.scope, [settingsNumberField('timeoutMs'), settingsTextField('baseURL')])
    host.publish({
      status: 'ready',
      writable: true,
      value: { timeoutMs: 60_000, baseURL: 'https://search.test/v1' },
      base: { timeoutMs: 60_000, baseURL: 'https://search.test/v1' },
      user: {},
    })
    return { host, subject }
  }

  it('reports a failed credential write even when another credential succeeds', async () => {
    const host = stubScope<Record<string, unknown>>()
    host.publish({ status: 'ready', writable: true, value: {} })
    const first = vi.fn(() => Promise.resolve(false))
    const second = vi.fn(() => Promise.resolve(true))
    const subject = new SettingsFormModel(host.scope, [], [{ field: 'first', write: first }, { field: 'second', write: second }])
    subject.actions().edit('first', 'one')
    subject.actions().edit('second', 'two')
    await subject.save()
    expect(first).toHaveBeenCalledWith('one')
    expect(second).toHaveBeenCalledWith('two')
    expect(subject.shell()).toMatchObject({ failed: true, dirty: true })
  })

  it('retains drafts after transport failure and allows a retry', async () => {
    const { host, subject } = form()
    subject.actions().edit('timeoutMs', '9000')
    host.mutate.mockRejectedValueOnce(new Error('disconnected'))
    await subject.save()
    expect(subject.shell()).toMatchObject({ dirty: true, failed: true, saving: false })
    acceptWrites(host)
    await subject.save()
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false, saving: false })
  })

  it('shows the effective value and stays clean until something is staged', () => {
    const { subject } = form()

    expect(subject.field('timeoutMs')).toEqual({ text: '60000', overridden: false, invalid: false })
    expect(subject.shell()).toMatchObject({ available: true, writable: true, dirty: false, invalid: false })
  })

  it('marks a field the user layer carries as overridden', () => {
    const { host, subject } = form()

    host.publish({ value: { timeoutMs: 60_000 }, user: { timeoutMs: 60_000 } })

    // An override equal to the composition default is still an override.
    expect(subject.field('timeoutMs').overridden).toBe(true)
  })

  it('writes nothing until the form is saved', async () => {
    const { host, subject } = form()
    acceptWrites(host)

    subject.actions().edit('timeoutMs', '9000')

    expect(subject.field('timeoutMs')).toEqual({ text: '9000', overridden: true, invalid: false })
    expect(subject.shell().dirty).toBe(true)
    expect(host.mutate).not.toHaveBeenCalled()

    await subject.save()

    expect(host.mutate.mock.calls.map(([ops]) => ops)).toEqual([[['timeoutMs', 9_000]].map(([field, value]) => ({ op: 'set', path: [field], value }))])
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false, saving: false })
  })

  it('drops a draft that settles back on the value already shown', async () => {
    const { host, subject } = form()

    subject.actions().edit('timeoutMs', '9000')
    subject.actions().edit('timeoutMs', '60000')

    expect(subject.shell().dirty).toBe(false)
    await subject.save()

    expect(host.mutate).not.toHaveBeenCalled()
  })

  it('refuses to save while a draft is not a value the field accepts', async () => {
    const { host, subject } = form()

    subject.actions().edit('timeoutMs', 'soon')

    expect(subject.field('timeoutMs')).toEqual({ text: 'soon', overridden: false, invalid: true })
    expect(subject.shell()).toMatchObject({ dirty: true, invalid: true })

    await subject.save()

    expect(host.mutate).not.toHaveBeenCalled()
    expect(subject.field('timeoutMs').text).toBe('soon')
  })

  it('stages a reset that clears the field only once saved', async () => {
    const { host, subject } = form()
    acceptWrites(host)
    host.publish({ value: { timeoutMs: 9_000 }, user: { timeoutMs: 9_000 } })

    subject.actions().resetField('timeoutMs')

    // The badge previews the save: the field will no longer be overridden.
    expect(subject.field('timeoutMs')).toEqual({ text: '60000', overridden: false, invalid: false })
    expect(host.mutate).not.toHaveBeenCalled()

    await subject.save()

    expect(host.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['timeoutMs'] }], undefined)
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false })
  })

  it('treats resetting an inherited field as no change at all', async () => {
    const { host, subject } = form()

    subject.actions().resetField('timeoutMs')

    expect(subject.shell().dirty).toBe(false)
    await subject.save()

    expect(host.mutate).not.toHaveBeenCalled()
  })

  it('clears a number field by emptying it', async () => {
    const { host, subject } = form()
    acceptWrites(host)
    host.publish({ user: { timeoutMs: 9_000 } })

    subject.actions().edit('timeoutMs', '')

    expect(subject.field('timeoutMs')).toEqual({ text: '', overridden: false, invalid: false })
    await subject.save()

    expect(host.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['timeoutMs'] }], undefined)
  })

  it('clears a text field by emptying it', async () => {
    const { host, subject } = form()
    acceptWrites(host)
    host.publish({ user: { baseURL: 'https://search.test/v1' } })

    subject.actions().edit('baseURL', '   ')
    await subject.save()

    expect(host.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['baseURL'] }], undefined)
  })

  it('writes the trimmed text of a text field', async () => {
    const { host, subject } = form()
    acceptWrites(host)

    subject.actions().edit('baseURL', '  https://other.test  ')
    await subject.save()

    expect(host.mutate.mock.calls.map(([ops]) => ops)).toEqual([[['baseURL', 'https://other.test']].map(([field, value]) => ({ op: 'set', path: [field], value }))])
  })

  it('keeps the drafts a save did not land, and reports the failure', async () => {
    const { host, subject } = form()
    host.mutate.mockResolvedValue(false)

    subject.actions().edit('timeoutMs', '9000')
    await subject.save()

    // The stub Host accepted the call without storing it, exactly as a
    // validator that refuses the value does.
    expect(host.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['timeoutMs'], value: 9_000 }], undefined)
    expect(subject.shell()).toMatchObject({ dirty: true, failed: true, saving: false })
    expect(subject.field('timeoutMs').text).toBe('9000')
  })

  it('reports a reset the Host did not apply as a failure', async () => {
    const { host, subject } = form()
    host.mutate.mockResolvedValue(false)
    host.publish({ user: { timeoutMs: 9_000 } })

    subject.actions().resetField('timeoutMs')
    await subject.save()

    expect(host.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['timeoutMs'] }], undefined)
    expect(subject.shell().failed).toBe(true)
  })

  it('clears the failure as soon as the user edits again', async () => {
    const { host, subject } = form()
    host.mutate.mockResolvedValue(false)

    subject.actions().edit('timeoutMs', '9000')
    await subject.save()
    expect(subject.shell().failed).toBe(true)

    subject.actions().edit('timeoutMs', '9001')

    expect(subject.shell().failed).toBe(false)
  })

  it('discards every staged edit', async () => {
    const { host, subject } = form()

    subject.actions().edit('timeoutMs', '9000')
    subject.actions().discard()

    expect(subject.field('timeoutMs').text).toBe('60000')
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false })

    // A discard with nothing staged publishes nothing.
    const before = subject.shell()
    subject.actions().discard()
    expect(subject.shell()).toEqual(before)

    await subject.save()
    expect(host.mutate).not.toHaveBeenCalled()
  })

  it('refuses a second save while one is in flight', async () => {
    const { host, subject } = form()
    acceptWrites(host)

    subject.actions().edit('timeoutMs', '9000')
    const first = subject.save()
    expect(subject.shell().saving).toBe(true)
    const second = subject.save()
    await Promise.all([first, second])

    expect(host.mutate).toHaveBeenCalledTimes(1)
  })

  it('publishes a projection whenever the scope or a draft changes', () => {
    const { host, subject } = form()
    const store = subject.bind(() => subject.field('timeoutMs').text)
    expect(store.getSnapshot()).toBe('60000')

    host.publish({ value: { timeoutMs: 1_000 } })
    expect(store.getSnapshot()).toBe('1000')

    subject.actions().edit('timeoutMs', '2000')
    expect(store.getSnapshot()).toBe('2000')
  })

  it('refuses to address a field the card never declared', () => {
    const { subject } = form()

    expect(() => subject.field('nope')).toThrow('plugin card has no field nope')
  })

  it('renders an absent section value as an empty draft', () => {
    const host = stubScope<Record<string, unknown>>()
    const subject = new SettingsFormModel(host.scope, [settingsNumberField('timeoutMs'), settingsTextField('baseURL')])

    host.publish({ status: 'ready', writable: true, value: {}, base: {}, user: undefined })

    expect(subject.field('timeoutMs').text).toBe('')
    expect(subject.field('baseURL').text).toBe('')
    expect(subject.shell().available).toBe(true)
  })

  it('stays unavailable while the namespace is not served', () => {
    const host = stubScope<Record<string, unknown>>()
    const subject = new SettingsFormModel(host.scope, [settingsNumberField('timeoutMs')])

    host.publish({ status: 'unavailable' })

    expect(subject.shell()).toMatchObject({ available: false, writable: false })
  })
})

describe('SettingsFormModel beside other writers', () => {
  /** A Host that refuses stale revisions, and a second writer whose edits this client hears of when `announced` or refused. */
  function shared(value: Record<string, unknown> = { timeoutMs: 1_000, baseURL: 'https://a.test', sizes: { a: 1, b: 2 } }) {
    const host = stubScope<Record<string, unknown>>()
    let stored = structuredClone(value)
    let revision = 1
    const publish = (): void => { host.publish({ status: 'ready', writable: true, value: structuredClone(stored), base: {}, user: stored, revision }) }
    const accept = (ops: readonly SettingsFormPathOp[]): void => {
      stored = structuredClone(stored)
      for (const op of ops) {
        const parent = op.path.slice(0, -1).reduce<Record<string, unknown>>((node, key) => node[key] as Record<string, unknown>, stored)
        if (op.op === 'set') parent[op.path.at(-1)!] = op.value
        else Reflect.deleteProperty(parent, op.path.at(-1)!)
      }
      revision += 1
    }
    host.mutate.mockImplementation((ops, expected) => {
      const fresh = expected === revision
      if (fresh) accept(ops)
      publish()
      return Promise.resolve(fresh)
    })
    publish()
    const credential = vi.fn(() => Promise.resolve(true))
    const subject = new SettingsFormModel(host.scope, [
      settingsNumberField('timeoutMs'), settingsTextField('baseURL'),
      {
        field: 'sizes',
        format: () => '',
        parse: (text) => {
          const sizes = host.scope.getSnapshot().value?.['sizes'] as Record<string, unknown>
          return { kind: 'members', members: text.split(',').map((edit) => {
            const [key = '', size] = edit.split('=')
            const path = ['sizes', key]
            return { path, ops: sizes[key] === Number(size) ? [] : [{ op: 'set', path, value: Number(size) }] }
          }) }
        },
      },
    ], [{ field: 'apiKey', write: credential }])
    const elsewhere = (path: readonly string[], next: unknown, announced = true): void => {
      accept([{ op: 'set', path, value: next }])
      if (announced) publish()
    }
    return { host, subject, credential, elsewhere, stored: () => stored }
  }

  it.each([true, false])('keeps their changes to values without a draft (announced: %s)', async (announced) => {
    const { host, subject, elsewhere, stored } = shared()
    subject.actions().edit('timeoutMs', '9000')
    subject.actions().edit('sizes', 'a=5')
    elsewhere(['baseURL'], 'https://b.test', announced)
    elsewhere(['sizes', 'b'], 7, announced)

    await subject.save()

    expect(stored()).toEqual({ timeoutMs: 9_000, baseURL: 'https://b.test', sizes: { a: 5, b: 7 } })
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false })
    expect(host.mutate).toHaveBeenCalledTimes(announced ? 1 : 2)
  })

  it.each([
    ['timeoutMs', '9000', ['timeoutMs'], 2_000, 9_000],
    ['sizes', 'a=5', ['sizes', 'a'], 3, 5],
  ] as const)('holds a save that would overwrite their change to %s until it is repeated', async (field, text, path, theirs, ours) => {
    const { host, subject, elsewhere, stored } = shared()
    const read = () => path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], stored())
    subject.actions().edit(field, text)
    elsewhere(path, theirs)

    await subject.save()

    expect(host.mutate).not.toHaveBeenCalled()
    expect(read()).toBe(theirs)
    expect(subject.shell()).toMatchObject({ dirty: true, failed: true, conflict: true })
    expect(subject.field(field).text).toBe(text)

    await subject.save()

    expect(read()).toBe(ours)
    expect(subject.shell()).toEqual({ available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false })
  })

  it('reports their change also when a draft was no value at the time, and forgets the report on an edit', async () => {
    const { subject, elsewhere, stored } = shared()
    subject.actions().edit('timeoutMs', 'soon')
    elsewhere(['timeoutMs'], 2_000)
    subject.actions().edit('timeoutMs', '9000')
    await subject.save()
    expect(subject.shell().conflict).toBe(true)
    expect(stored()['timeoutMs']).toBe(2_000)
    subject.actions().edit('timeoutMs', '9001')
    expect(subject.shell()).toMatchObject({ failed: false, dirty: true })
    expect(subject.shell().conflict).toBeUndefined()
  })

  it('follows their change of a value whose draft had returned to what was stored', () => {
    const { subject, elsewhere } = shared()
    subject.actions().edit('timeoutMs', '9000')
    subject.actions().edit('timeoutMs', '1000')
    elsewhere(['timeoutMs'], 2_000)
    expect(subject.field('timeoutMs').text).toBe('2000')
    expect(subject.shell().dirty).toBe(false)
  })

  it('has nothing left to write when they stored the same value', async () => {
    const { host, subject, elsewhere } = shared()
    subject.actions().edit('timeoutMs', '9000')
    subject.actions().edit('sizes', 'a=5')
    elsewhere(['timeoutMs'], 9_000, false)
    elsewhere(['sizes', 'a'], 5, false)
    await subject.save()
    expect(host.mutate).toHaveBeenCalledTimes(1)
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false })
  })

  it('gives a refused write up once no newer section came with the refusal', async () => {
    const { host, subject, elsewhere } = shared()
    const refuse = (url?: string) => () => {
      if (url !== undefined) elsewhere(['baseURL'], url)
      return Promise.resolve(false)
    }
    host.mutate.mockImplementationOnce(refuse('https://b.test')).mockImplementationOnce(refuse('https://c.test')).mockImplementationOnce(refuse())
    subject.actions().edit('timeoutMs', '9000')
    await subject.save()
    expect(host.mutate).toHaveBeenCalledTimes(3)
    expect(subject.shell()).toMatchObject({ dirty: true, failed: true })
    expect(subject.shell().conflict).toBeUndefined()
  })

  it('ends the drafts the section accepted when only a secret was refused', async () => {
    const { subject, credential, elsewhere, stored } = shared()
    credential.mockResolvedValueOnce(false)
    subject.actions().edit('baseURL', ' https://c.test ')
    subject.actions().edit('apiKey', 'secret')
    await subject.save()
    expect(subject.shell()).toMatchObject({ dirty: true, failed: true })
    elsewhere(['baseURL'], 'https://b.test')
    await subject.save()
    expect(stored()['baseURL']).toBe('https://b.test')
    expect(subject.shell()).toMatchObject({ dirty: false, failed: false })
  })
})

describe('settingsBooleanField', () => {
  const spec = settingsBooleanField('enabled')

  it('formats a stored boolean and nothing else', () => {
    expect(spec.format(true)).toBe('true')
    expect(spec.format(false)).toBe('false')
    expect(spec.format(undefined)).toBe('')
    expect(spec.format('true')).toBe('')
  })

  it('parses its two drafts, clears on empty, and refuses anything else', () => {
    expect(spec.parse('true')).toEqual({ kind: 'set', value: true })
    expect(spec.parse('false')).toEqual({ kind: 'set', value: false })
    expect(spec.parse('')).toEqual({ kind: 'clear' })
    expect(spec.parse('yes')).toBeUndefined()
  })
})
