/**
 * Lossless repair of model arguments for MCP tools that automatic tool search serves. A value is converted only
 * when it fails the JSON type its schema declares and the conversion keeps all of its information: a numeric or
 * boolean string where a number, integer, or boolean is declared, a number where a string is declared, JSON text
 * of an array or object where that type is declared, and an object whose single property holds the array where an
 * array is declared.
 *
 * @module
 */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** JSON number text without a sign prefix, leading zeros, or surrounding whitespace. */
const NUMBER_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/

/** JSON integer text without a sign prefix, leading zeros, or surrounding whitespace. */
const INTEGER_TEXT = /^-?(?:0|[1-9]\d*)$/

type JsonRecord = { [key: string]: JsonValue }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonRecord(value: JsonValue): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The JSON types a schema node declares, or undefined when it declares none. */
function declaredTypes(schema: Record<string, unknown>): readonly string[] | undefined {
  const type = schema['type']
  if (typeof type === 'string') return [type]
  if (Array.isArray(type) && type.every(entry => typeof entry === 'string')) return type
  return undefined
}

function hasType(type: string, value: JsonValue): boolean {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number'
    case 'integer': return typeof value === 'number' && Number.isInteger(value)
    case 'boolean': return typeof value === 'boolean'
    case 'null': return value === null
    case 'array': return Array.isArray(value)
    case 'object': return isJsonRecord(value)
    // An unknown type name is the server's concern; repair never second-guesses it.
    default: return true
  }
}

/** Whether every number inside a parsed value survived JSON.parse exactly. */
function parsedExactly(value: JsonValue): boolean {
  if (typeof value === 'number') return !Number.isInteger(value) || Number.isSafeInteger(value)
  if (Array.isArray(value)) return value.every(parsedExactly)
  if (isJsonRecord(value)) return Object.values(value).every(parsedExactly)
  return true
}

/** Parse JSON text of one container type, or return undefined. */
function parseContainer(text: string, type: 'array' | 'object'): JsonValue | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith(type === 'array' ? '[' : '{')) return undefined
  let parsed: JsonValue
  try {
    parsed = JSON.parse(trimmed) as JsonValue
  } catch (_malformed) {
    // Text that is not JSON stays unchanged; the server reports the type mismatch.
    return undefined
  }
  return hasType(type, parsed) && parsedExactly(parsed) ? parsed : undefined
}

/** Convert a value to one declared type without losing information, or return undefined. */
function convert(type: string, value: JsonValue): JsonValue | undefined {
  switch (type) {
    case 'number':
      return typeof value === 'string' && NUMBER_TEXT.test(value) && Number.isFinite(Number(value))
        && (!INTEGER_TEXT.test(value) || Number.isSafeInteger(Number(value)))
        ? Number(value) : undefined
    case 'integer':
      return typeof value === 'string' && INTEGER_TEXT.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined
    case 'boolean':
      return value === 'true' ? true : value === 'false' ? false : undefined
    case 'string':
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined
    case 'array': {
      if (typeof value === 'string') return parseContainer(value, 'array')
      if (!isJsonRecord(value)) return undefined
      const entries = Object.values(value)
      const [only] = entries
      return entries.length === 1 && Array.isArray(only) ? only : undefined
    }
    case 'object':
      return typeof value === 'string' ? parseContainer(value, 'object') : undefined
    default:
      return undefined
  }
}

function repairValue(schema: unknown, value: JsonValue): JsonValue {
  if (!isRecord(schema)) return value
  let repaired = value
  const types = declaredTypes(schema)
  if (types !== undefined && !types.some(type => hasType(type, value))) {
    for (const type of types) {
      const converted = convert(type, value)
      if (converted !== undefined) {
        repaired = converted
        break
      }
    }
  }
  if (Array.isArray(repaired)) {
    const items = schema['items']
    if (!isRecord(items)) return repaired
    const original = repaired
    const next = original.map(item => repairValue(items, item))
    return next.some((item, index) => item !== original[index]) ? next : original
  }
  if (isJsonRecord(repaired)) {
    const properties = schema['properties']
    if (!isRecord(properties)) return repaired
    let next: JsonRecord | undefined
    for (const [key, entry] of Object.entries(repaired)) {
      if (!Object.hasOwn(properties, key)) continue
      const fixed = repairValue(properties[key], entry)
      if (fixed === entry) continue
      next ??= { ...repaired }
      next[key] = fixed
    }
    return next ?? repaired
  }
  return repaired
}

/**
 * Repair one call's arguments against the tool's input schema. Only `type`, `properties`, and `items` guide the
 * repair; composite keywords such as `anyOf` leave their values unchanged.
 * @param schema - the tool's JSON input schema.
 * @param args - the model's parsed, losslessly JSON-serializable arguments; never mutated.
 * @returns `args` itself when nothing needs repair, otherwise a repaired copy.
 */
export function repairToolArguments(schema: Record<string, unknown>, args: unknown): JsonValue {
  return repairValue(schema, args as JsonValue)
}
