import { useSyncExternalStore } from 'react'
import type { ContextEditorSettings } from '../src/settings.ts'
import { DEFAULT_CONTEXT_EDITOR_SETTINGS } from '../src/settings.ts'
import { createContextEditorStore } from '../src/client/store.ts'

/** A live context editor store with the `useStore` seat and the bound actions a registration hands its components. */
export function editorStore() {
  const store = createContextEditorStore().create()
  const useStore = <R>(select: (state: ReturnType<typeof store.getSnapshot>) => R): R =>
    select(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))
  return { store, useStore, actions: store.actions }
}

/** A selector hook over a fixed value, like an injected `hooks` member. */
export function fixedHook<T>(value: T) {
  return <R>(select: (current: T) => R): R => select(value)
}

/** Settings hook with the given overrides. */
export function settingsHook(settings: Partial<ContextEditorSettings> = {}) {
  return fixedHook<ContextEditorSettings>({ ...DEFAULT_CONTEXT_EDITOR_SETTINGS, ...settings })
}
