/** Styles and dictionaries of the progress displays. */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as locales from '../src/client/progress/locales.ts'

describe('styles', () => {
  const css = readFileSync(fileURLToPath(new URL('../src/client/progress/progress.module.css', import.meta.url)), 'utf8')

  it('stops every transition and animation under reduced motion', () => {
    const [moving = '', still = ''] = css.split('@media (prefers-reduced-motion: reduce)')
    const animated = [...moving.matchAll(/([^{}]+)\{[^{}]*(?:transition|animation):[^{}]*\}/g)].map(match => match[1]!.trim())
    expect(animated.length).toBeGreaterThan(0)
    for (const selector of animated) expect(still).toContain(selector.split('\n').at(-1)!.trim())
    expect(still).toMatch(/(?:transition|animation): none/)
  })

  it('lets long text give way in a narrow card instead of pushing the menu or a number out of it', () => {
    const rules = (selector: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(match => match[1]!.trim().split('\n').at(-1) === selector).map(match => match[2]!)
    for (const selector of ['.stage', '.lineCard .stage', '.lineCard .model', '.stepName']) {
      expect(rules(selector).length, selector).toBeGreaterThan(0)
      expect(rules(selector).join(''), selector).not.toContain('flex: none')
    }
    expect(rules('.windowSizes').join('')).toContain('flex-wrap: wrap')
    expect(css.slice(css.indexOf('@container (max-width: 340px)'))).toMatch(/\.windowScale \{\s+flex-basis: 100%/)
  })
})

describe('dictionaries', () => {
  const { PROGRESS_NS: _ns, ...dictionaries } = locales
  const placeholders = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(match => match[0]).sort()

  it.each(Object.entries(dictionaries))('%s translates every key with its values', (_language, dictionary) => {
    expect(Object.keys(dictionary).sort()).toEqual(Object.keys(locales.en).sort())
    for (const [key, text] of Object.entries(dictionary)) {
      expect(text).not.toBe('')
      expect(placeholders(text), key).toEqual(placeholders(locales.en[key as keyof typeof locales.en]))
    }
  })

  it('covers the eight shipped languages', () => {
    expect(Object.keys(dictionaries).sort()).toEqual(['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'])
  })
})
