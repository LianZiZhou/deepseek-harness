/**
 * The YAML exchange document of scenario kits: a top-level `kits` mapping of kit ids to kit documents, the same form
 * the `kits` field of this package's Config takes.
 * @module @deepseek-ai/dsh-scenario-kits/yaml
 */

import { parse, stringify } from 'yaml'
import type { ScenarioKit } from './types.ts'
import { ScenarioKitSchema } from './schema.ts'

/**
 * Render kits as an exchange document.
 * @param kits - the kits to export, by id, in output order.
 * @returns the YAML text.
 */
export function exportKits(kits: Readonly<Record<string, ScenarioKit>>): string {
  return stringify({ kits })
}

/** One entry of a parsed exchange document. */
export type ParsedKit =
  | { readonly kit: string; readonly ok: true; readonly document: ScenarioKit }
  | { readonly kit: string; readonly ok: false; readonly reason: string }

/**
 * Parse an exchange document into its entries, validating each kit's fields on its own.
 * @param text - the YAML text.
 * @returns the entries in document order.
 * @throws Error when the text is not YAML or has no `kits` mapping.
 */
export function parseKits(text: string): ParsedKit[] {
  const value: unknown = parse(text)
  const kits = isRecord(value) ? value.kits : undefined
  if (!isRecord(kits)) throw new Error('the document has no top-level `kits` mapping')
  return Object.entries(kits).map(([kit, raw]): ParsedKit => {
    try {
      // The schema call validates the value; its parameter type names the accepted input, not a checked one.
      return { kit, ok: true, document: ScenarioKitSchema(raw as ScenarioKit) }
    } catch (error) {
      return { kit, ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
