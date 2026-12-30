/** Readers for element attributes, which a model wrote and may have any JSON type. */
import type { HandlerReference } from '../runtime/protocol.ts'

/** Attributes of one element. */
export type Attributes = Readonly<Record<string, unknown>>

/** Emphasis shared by text, badges, notices, and figures. */
export type Tone = 'muted' | 'accent' | 'success' | 'warning' | 'danger'

/** One choice of a control. */
export interface Choice {
  /** Position in the option list, which identifies the choice in the page. */
  readonly id: string
  readonly label: string
  readonly value: unknown
}

const TONES: Readonly<Record<string, Tone>> = {
  muted: 'muted', neutral: 'muted', secondary: 'muted', accent: 'accent', info: 'accent', primary: 'accent',
  success: 'success', positive: 'success', warning: 'warning', caution: 'warning', danger: 'danger', error: 'danger', negative: 'danger',
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Read text.
 * @param value - attribute value.
 * @returns the text, or an empty string for values without a text form.
 */
export function textOf(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/**
 * Read a finite number.
 * @param value - attribute value.
 * @returns the number, or undefined.
 */
export function numberOf(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isFinite(number) ? number : undefined
}

/**
 * Read an emphasis name, including common synonyms.
 * @param value - attribute value.
 * @returns the tone, or undefined for ordinary text.
 */
export function toneOf(value: unknown): Tone | undefined {
  return typeof value === 'string' && Object.hasOwn(TONES, value) ? TONES[value] : undefined
}

/**
 * Read an event handler.
 * @param value - attribute value.
 * @returns the handler id, or undefined when the attribute is not a function.
 */
export function handlerOf(value: unknown): string | undefined {
  const isHandler = (item: unknown): item is HandlerReference => isRecord(item) && typeof item.$f === 'string'
  return isHandler(value) ? value.$f : undefined
}

/**
 * Read a list.
 * @param value - attribute value.
 * @returns the list, or an empty one.
 */
export function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * Read the choices of a select or tab control.
 * @param value - strings, numbers, or `{ label, value }` objects.
 * @returns the choices in order.
 */
export function choicesOf(value: unknown): readonly Choice[] {
  return listOf(value).map((option, index) => {
    if (!isRecord(option)) return { id: String(index), label: textOf(option), value: option }
    const chosen = option.value ?? option.id ?? option.key ?? option.label
    return { id: String(index), label: textOf(option.label ?? option.name ?? chosen), value: chosen }
  })
}

/**
 * Read one field of a table or chart row.
 * @param row - object row, or list row addressed by position.
 * @param key - field name.
 * @param index - column position.
 * @returns the field value.
 */
export function fieldOf(row: unknown, key: string, index: number): unknown {
  return Array.isArray(row) ? row[index] : isRecord(row) ? row[key] : index === 0 ? row : undefined
}

/**
 * Read table columns.
 * @param value - names or `{ key, label }` objects.
 * @param rows - rows, whose first object names the columns when none are given.
 * @returns the columns in order.
 */
export function columnsOf(value: unknown, rows: readonly unknown[]): readonly { readonly key: string; readonly label: string }[] {
  const columns = listOf(value)
  if (columns.length === 0) return isRecord(rows[0]) ? Object.keys(rows[0]).map(key => ({ key, label: key })) : []
  return columns.map((column) => {
    if (!isRecord(column)) return { key: textOf(column), label: textOf(column) }
    const key = textOf(column.key ?? column.id ?? column.field ?? column.label)
    return { key, label: textOf(column.label ?? column.title ?? column.header) || key }
  })
}
