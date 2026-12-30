/** The program that runs inside QuickJS and turns `ui` source into an interface tree. */

/** Component names a program can use without declaring them. */
export const COMPONENTS = [
  'Card', 'Row', 'Column', 'Grid', 'Tabs', 'Tab', 'Divider', 'Heading', 'Text', 'Badge', 'Callout', 'Code', 'Button', 'Slider',
  'NumberInput', 'TextInput', 'Select', 'Switch', 'Checkbox', 'Segmented', 'Stat', 'Progress', 'Item', 'Table', 'LineChart',
  'BarChart', 'Drawing', 'PluginCard',
] as const

/** Formats a number or a time with the page's locale data, which QuickJS lacks. */
export type GuestFormat = (kind: 'number' | 'date', value: number, options: string) => string

interface Cells { list: unknown[]; at: number }
interface GuestElement { type: unknown; props: Record<string, unknown>; children: unknown[] }

/**
 * Install the renderer in a QuickJS global. The function is sent there as source text, so its body refers to nothing
 * outside itself.
 * @param components - component names passed through to the page.
 * @param maxNodes - largest interface tree one program may render.
 */
export function installGuest(components: readonly string[], maxNodes: number): void {
  const Fragment = 'Fragment'
  const instances = new Map<string, Cells>()
  const named = new Map<string, Cells>()
  const top: Cells = { list: [], at: 0 }
  let current = top
  let handlers: Record<string, (value: unknown) => void> = {}
  let outbox: { text: string; data?: unknown }[] = []
  let opened: string | null = null
  let lists: Record<string, unknown[] | undefined> = {}
  const asks = new Set<string>()
  let used = false
  let failures: [block: number, message: string][] = []
  /** Block whose statements or elements are being evaluated. */
  let block = 0
  let nodes = 0
  let program: (root: (index: number, render: () => unknown) => void, enter: (index: number) => void) => void = () => undefined
  let roots: unknown[] = []

  const { dshFormat } = globalThis as typeof globalThis & { dshFormat: GuestFormat }
  const dateParts = { dateStyle: 'medium' }
  const timeParts = { timeStyle: 'short' }
  const define = (prototype: object, name: string, kind: 'number' | 'date', fallback?: object): void => {
    Object.defineProperty(prototype, name, {
      value(this: unknown, locale?: unknown, options?: unknown): string {
        return dshFormat(kind, Number(this), JSON.stringify([locale ?? [], options ?? fallback ?? {}]))
      },
    })
  }
  define(Number.prototype, 'toLocaleString', 'number')
  define(Date.prototype, 'toLocaleString', 'date', { ...dateParts, ...timeParts })
  define(Date.prototype, 'toLocaleDateString', 'date', dateParts)
  define(Date.prototype, 'toLocaleTimeString', 'date', timeParts)
  const formatter = (kind: 'number' | 'date', fallback?: object) => function Format(locale?: unknown, options?: unknown): object {
    const settings = JSON.stringify([locale ?? [], options ?? fallback ?? {}])
    return { format: (value: unknown): string => dshFormat(kind, Number(value), settings) }
  }
  Object.assign(globalThis, { Intl: { NumberFormat: formatter('number'), DateTimeFormat: formatter('date', dateParts) } })

  const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
  const cell = <T>(make: () => T): T => {
    const cells = current
    if (cells.at >= cells.list.length) cells.list.push(make())
    return cells.list[cells.at++] as T
  }
  const useState = (initial: unknown): [unknown, (next: unknown) => void] => {
    const state = cell(() => {
      const made = {
        value: typeof initial === 'function' ? (initial as () => unknown)() : initial,
        set: (next: unknown): void => { made.value = typeof next === 'function' ? (next as (value: unknown) => unknown)(made.value) : next },
      }
      return made
    })
    return [state.value, state.set]
  }
  const useMemo = (make: () => unknown, inputs?: unknown[]): unknown => {
    const memo = cell((): { value?: unknown; inputs?: unknown[] | undefined } => ({}))
    if (memo.inputs === undefined || inputs === undefined || inputs.some((input, index) => !Object.is(input, memo.inputs?.[index]))) {
      memo.value = make()
      memo.inputs = inputs
    }
    return memo.value
  }
  const useRef = (value: unknown): { current: unknown } => cell(() => ({ current: value }))
  const useCallback = (callback: unknown): unknown => callback
  const useEffect = (): void => { cell(() => null) }
  const h = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): GuestElement =>
    ({ type, props: props ?? {}, children })
  const send = (text: unknown, data?: unknown): void => { outbox.push({ text: String(text), data }) }
  const openSession = (id: unknown): void => { opened = String(id) }
  const listOf = (name: string) => (): unknown[] => {
    asks.add(name)
    return [...lists[name] ?? []]
  }

  const guarded = (read: () => unknown): unknown => {
    try {
      return read()
    } catch (error) {
      failures.push([block, messageOf(error)])
      return undefined
    }
  }
  const pathOf = (child: unknown, path: string, index: number): string => {
    const key = typeof child === 'object' && child !== null && 'props' in child ? (child as GuestElement).props.key : undefined
    return `${path}.${typeof key === 'string' || typeof key === 'number' ? key : index}`
  }
  const output = (value: unknown, path: string): unknown => {
    if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'function') return null
    if (typeof value !== 'object') return `${value as string | number}`
    nodes += 1
    if (nodes > maxNodes) throw new Error('The interface is too large')
    if (Array.isArray(value)) return value.map((child, index) => output(child, pathOf(child, path, index)))
    const element = value as GuestElement
    if (!Array.isArray(element.children) || typeof element.props !== 'object') return null
    if (typeof element.type === 'function') {
      const at = `${path}/${element.type.name}`
      const outer = current
      const cells = instances.get(at) ?? { list: [], at: 0 }
      instances.set(at, cells)
      cells.at = 0
      current = cells
      let result: unknown
      try {
        result = (element.type as (props: unknown) => unknown)({ ...element.props, children: element.children })
      } finally {
        current = outer
      }
      return output(result, at)
    }
    const props: Record<string, unknown> = {}
    for (const [name, property] of Object.entries(element.props)) {
      if (name === 'key') continue
      if (typeof property === 'function') {
        const id = `${path}:${name}`
        handlers[id] = property as (value: unknown) => void
        props[name] = { $f: id }
      } else props[name] = property
    }
    return {
      t: String(element.type), k: element.props.key, p: props,
      c: element.children.map((child, index) => output(child, pathOf(child, path, index))),
    }
  }

  const library: Record<string, unknown> = {
    $h: h, Fragment, useState, useMemo, useRef, useCallback, useEffect, send,
    openSession, useSessions: listOf('sessions'), usePlugins: listOf('plugins'),
    React: { useState, useMemo, useRef, useCallback, useEffect, Fragment, createElement: h },
    $g: guarded,
    $s: (name: string, initial: unknown) => {
      const outer = current
      current = named.get(name) ?? { list: [], at: 0 }
      named.set(name, current)
      current.at = 0
      try {
        return useState(initial)
      } finally {
        current = outer
      }
    },
  }
  for (const name of components) library[name] = name
  const names = Object.keys(library)

  const render = (sent: readonly { text: string; data?: unknown }[] = [], open: string | null = null): string => {
    roots = []
    failures = []
    handlers = {}
    nodes = 0
    current = top
    top.at = 0
    outbox = []
    block = 0
    const failed: (() => void)[] = []
    try {
      program((index, make) => {
        const home = block
        const draw = (): void => {
          block = home
          roots[index] = guarded(() => output(make(), `r${index}`)) ?? null
        }
        const known = failures.length
        draw()
        if (failures.length === known) return
        failures.length = known
        failed.push(draw)
      }, (index) => { block = index })
    } catch (error) {
      failures.push([block, messageOf(error)])
    }
    // A part can use a name that the program declares below it; the name has its value now.
    for (const draw of failed) draw()
    // A statement that throws stops the script, which can leave holes before later roots.
    return JSON.stringify({
      roots: Array.from(roots, root => root ?? null), send: sent, open, asks: [...asks], problems: failures.slice(0, 5),
    })
  }
  Object.assign(globalThis, {
    dshLoad: (script: string): string => {
      // The inner function lets a program declare a name that the library also provides.
      const run = (0, eval)(`(function(${names.join(',')},$root,$block){"use strict";(()=>{${script}\n})()})`) as (...values: unknown[]) => void
      program = (root, enter) => { run(...Object.values(library), root, enter) }
      asks.clear()
      return render()
    },
    dshLists: (json: string): string => {
      lists = JSON.parse(json) as Record<string, unknown[]>
      if (!used) {
        // State that starts from a list was created while the list was empty.
        instances.clear()
        named.clear()
        top.list = []
      }
      return render()
    },
    dshEvent: (id: string, value: unknown): string => {
      outbox = []
      opened = null
      used = true
      const handler = handlers[id]
      if (handler !== undefined) guarded(() => {
        try {
          handler(value)
        } catch (error) {
          // Handlers written for DOM events read `event.target`; give them one before reporting a failure.
          try {
            handler({ target: { value, checked: value }, preventDefault: () => undefined })
          } catch (_sameFailure) {
            throw error
          }
        }
      })
      // Only the handler may ask the page for something; the program's statements run again below.
      return render(outbox, opened)
    },
  })
}
