import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'

const DICTIONARY: Record<string, string> = { ...commonEn, ...en }

/** English debugger translator for component tests. */
export const t = (key: string, params: Record<string, unknown> = {}): string => {
  const template = DICTIONARY[key] ?? key
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = params[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  })
}
