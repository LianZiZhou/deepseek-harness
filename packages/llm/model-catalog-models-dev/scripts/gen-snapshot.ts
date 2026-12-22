/**
 * Regenerate the bundled models.dev catalog in `src/snapshot.generated.ts`.
 *
 * Usage: `tsx packages/llm/model-catalog-models-dev/scripts/gen-snapshot.ts [--from <api.json>]`.
 * Without `--from` it downloads https://models.dev/api.json. The bundled copy
 * keeps canonical models and the provider spellings that resolve to them, and
 * leaves out provider-only models, parameters, and provider listings; the downloaded copy the service stores
 * keeps those too.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { trimApiDocument, type ModelRecord } from '../src/catalog.ts'

const URL_DEFAULT = 'https://models.dev/api.json'
const OUT = fileURLToPath(new URL('../src/snapshot.generated.ts', import.meta.url))

function quote(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll('\'', '\\\'')}'`
}

function literal(value: string | null): string {
  return value === null ? 'null' : quote(value)
}

function record([name, family, releaseDate]: ModelRecord): string {
  return `[${quote(name)}, ${literal(family)}, ${literal(releaseDate)}]`
}

async function main(): Promise<void> {
  const fromAt = process.argv.indexOf('--from')
  const raw: unknown = fromAt === -1
    ? await (await fetch(URL_DEFAULT, { headers: { accept: 'application/json' } })).json()
    : JSON.parse(readFileSync(process.argv[fromAt + 1]!, 'utf8'))
  const trimmed = trimApiDocument(raw, { complete: false, listings: new Set() })
  const retrievedAt = new Date().toISOString()
  const lines = [
    `/** Generated from ${URL_DEFAULT} by scripts/gen-snapshot.ts; do not edit. models.dev data is MIT-licensed. */`,
    '',
    "import type { ModelsDevDocument } from './catalog.ts'",
    '',
    '/** The catalog served until the first download completes, and whenever no newer stored copy is readable. */',
    'export const BUNDLED_DOCUMENT: ModelsDevDocument = {',
    '  format: 2,',
    `  source: ${quote(URL_DEFAULT)},`,
    `  retrievedAt: ${quote(retrievedAt)},`,
    `  checkedAt: ${quote(retrievedAt)},`,
    '  models: {',
    ...Object.entries(trimmed.models).map(([id, value]) => `    ${quote(id)}: ${record(value)},`),
    '  },',
    '  providers: {',
    ...Object.entries(trimmed.providers).flatMap(([provider, rows]) => [
      `    ${quote(provider)}: {`,
      ...Object.entries(rows).map(([id, row]) => `      ${quote(id)}: ${typeof row === 'string' ? quote(row) : record(row)},`),
      '    },',
    ]),
    '  },',
    '  parameters: {},',
    '  listings: {},',
    '}',
    '',
  ]
  writeFileSync(OUT, lines.join('\n'))
  process.stdout.write(`gen-snapshot: ${String(Object.keys(trimmed.models).length)} models, ${String(trimmed.skipped)} malformed entries left out\n`)
}

await main()
