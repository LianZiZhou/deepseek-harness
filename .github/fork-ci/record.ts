/**
 * Update `times.json` from the reports of a CI run.
 *
 * Usage: `bun record.ts <directory>`, where the directory holds the downloaded `test-times-*` artifacts of
 * one or more runs. A file that has a time on Node only, after a run on Bun, moves to the Node list.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { testFiles, type Times } from './plan.ts'

const path = resolve(import.meta.dirname, 'times.json')
const times = JSON.parse(readFileSync(path, 'utf8')) as Times
const node = new Set(times.node)
const seconds = new Map(Object.entries(times.seconds))
for (const report of readdirSync(Bun.argv[2]!, { recursive: true, encoding: 'utf8' })) {
  const lane = basename(report, '.json')
  if (basename(report) !== `${lane}.json` || lane !== 'bun' && lane !== 'node') continue
  const directory = resolve(Bun.argv[2]!, dirname(report))
  for (const [file, time] of Object.entries(JSON.parse(readFileSync(resolve(directory, `${lane}.json`), 'utf8')) as Record<string, number>)) {
    const entry = seconds.get(file) ?? [0, 0]
    entry[lane === 'bun' ? 0 : 1] = Math.round(time * 10) / 10
    seconds.set(file, entry)
    if (lane === 'node' && readdirSync(directory).includes('bun.json')) node.add(file)
  }
}
const current = testFiles().sort()
const listed = current.filter(file => Math.max(...seconds.get(file) ?? [0]) >= 1)
const rows = listed.map(file => `    ${JSON.stringify(file)}: [${seconds.get(file)!.join(', ')}]`)
writeFileSync(path, `{\n  "node": [\n${current.filter(file => node.has(file)).map(file => `    ${JSON.stringify(file)}`).join(',\n')}\n  ],\n  "seconds": {\n${rows.join(',\n')}\n  }\n}\n`)
