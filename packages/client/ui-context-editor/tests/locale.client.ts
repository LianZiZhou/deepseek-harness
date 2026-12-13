import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import type { EditorTranslate } from '../src/client/EditorParts.tsx'
import { en } from '../src/client/locales.ts'

const DICTIONARY: Record<string, string> = { ...commonEn, ...en }

/** English context editor translator for component tests. */
export const t: EditorTranslate = (key, params = {}) => {
  const template = DICTIONARY[key] ?? key
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = params[name]
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
  })
}
