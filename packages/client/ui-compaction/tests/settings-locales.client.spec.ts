/** The settings dictionaries agree on their keys and on the values that each text receives. */

import { describe, expect, it } from 'vitest'
import * as locales from '../src/client/settings/locales.ts'
import { t } from './settings-harness.client.ts'

const { zh, en, ja, es, fr, de, ru, pt } = locales
const DICTIONARIES: Readonly<Record<string, Readonly<Record<string, string>>>> = { en, ja, es, fr, de, ru, pt }

function placeholders(text: string | undefined): string[] {
  return [...(text ?? '').matchAll(/\{(\w+)\}/g)].map(match => match[1] ?? '').sort()
}

describe('settings dictionaries', () => {
  it.each(Object.keys(DICTIONARIES))('%s has the keys and placeholders of zh', (language) => {
    const dictionary = DICTIONARIES[language] ?? {}
    expect(Object.keys(dictionary).sort()).toEqual(Object.keys(zh).sort())
    for (const [key, text] of Object.entries(zh)) {
      expect(dictionary[key]?.trim(), key).toBeTruthy()
      expect(placeholders(dictionary[key]), key).toEqual(placeholders(text))
    }
  })

  it('gives every sample summary the same Markdown structure', () => {
    const structure = (text: string) => text.split('\n').map(line => /^(?:## |- |$)/.exec(line)?.[0] ?? 'text')
    for (const dictionary of Object.values(DICTIONARIES)) {
      expect(structure(dictionary['sample.summary'] ?? '')).toEqual(structure(zh['sample.summary']))
    }
  })

  it('labels the shared form frame', () => {
    expect(locales.formLabels(t)).toEqual({
      unavailable: en.unavailable, readOnly: en.readOnly, saveFailed: en.saveFailed, conflict: en.saveConflict, save: 'Save', saving: 'Saving…',
    })
  })
})
