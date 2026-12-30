/** Text of numbers, times, and script locations on the performance page. */
import { fileSizeText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { TimeRange, WindowScript } from '../types.ts'
import type { NS } from './locales.ts'

/** Translator of the page. */
export type PerfTranslate = PropsLocale<typeof NS>['t']

/**
 * Format a share or a CPU sum.
 * @param value - percentage.
 * @returns whole percent, for example `42%`.
 */
export function percentText(value: number): string {
  return `${String(Math.round(value))}%`
}

/**
 * Format a memory size.
 * @param bytes - byte count.
 * @returns for example `1.2 GB`.
 */
export function memoryText(bytes: number): string {
  return fileSizeText(bytes)
}

/**
 * Format a duration with the unit that keeps it short.
 * @param ms - milliseconds.
 * @param t - translator.
 * @returns for example `340 ms`, `2.4 s`, or `3 h 12 min`.
 */
export function durationText(ms: number, t: PerfTranslate): string {
  if (ms < 1_000) return t('unit.ms', { value: ms < 10 ? String(Math.round(ms * 10) / 10) : String(Math.round(ms)) })
  if (ms < 60_000) return t('unit.s', { value: String(Math.round(ms / 100) / 10) })
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return t('unit.min', { value: String(minutes) })
  const hours = t('unit.h', { value: String(Math.floor(minutes / 60)) })
  return minutes % 60 === 0 ? hours : `${hours} ${t('unit.min', { value: String(minutes % 60) })}`
}

/**
 * Format a time of day, with the date when it is not today.
 * @param at - Unix milliseconds.
 * @param t - translator, which names the locale.
 * @param seconds - whether to show seconds.
 * @returns the local time.
 */
export function timeText(at: number, t: PerfTranslate, seconds = true): string {
  const date = new Date(at)
  const today = date.toDateString() === new Date().toDateString()
  return timeFormat(t('dateLocale'), !today, seconds).format(date)
}

/** Formatters by locale and fields; creating one takes far longer than using it, and the timeline formats on every pointer move. */
const timeFormats = new Map<string, Intl.DateTimeFormat>()

function timeFormat(locale: string, day: boolean, seconds: boolean): Intl.DateTimeFormat {
  const key = `${locale} ${String(day)} ${String(seconds)}`
  let format = timeFormats.get(key)
  if (format === undefined) {
    format = new Intl.DateTimeFormat(locale, {
      ...day ? { month: 'numeric', day: 'numeric' } : {}, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...seconds ? { second: '2-digit' } : {},
    })
    timeFormats.set(key, format)
  }
  return format
}

/**
 * Format a period.
 * @param range - the period.
 * @param t - translator.
 * @returns start, end, and length.
 */
export function rangeText(range: TimeRange, t: PerfTranslate): string {
  return `${timeText(range.from, t)} – ${timeText(range.to, t)} · ${durationText(range.to - range.from, t)}`
}

/**
 * Shorten a script location to the package and file.
 * @param url - script URL or path.
 * @param line - 1-based line, 0 when unknown.
 * @returns for example `dsh-session/lib/index.js:120`, or an empty string for native code.
 */
export function locationText(url: string, line = 0): string {
  // A URL that joins several plugin bundles names none of them.
  if (url === '' || url.includes('/??')) return ''
  const path = decoded(url.replace(/[?#].*$/u, '')).replaceAll('\\', '/')
  const packaged = /.*\/node_modules\/(.+)$/u.exec(path)?.[1] ?? /.*\/packages\/[^/]+\/(.+)$/u.exec(path)?.[1]
  const short = (packaged ?? path.replace(/^\w+:\/\/[^/]*\//u, '').split('/').slice(-3).join('/')).replace('@deepseek-ai/', '')
  return line > 0 ? `${short}:${String(line)}` : short
}

/**
 * Name a script by what started it and where its code is.
 * @param script - script of a long frame.
 * @param t - translator.
 * @returns the name, and the function and location, which is empty when nothing more is known.
 */
export function scriptText(script: WindowScript, t: PerfTranslate): { readonly name: string; readonly where: string } {
  // Browsers cut a long source, so its closing quote can be missing.
  const source = /^\w+\[src="([^"\]]*)/u.exec(script.invoker)?.[1]
  const name = source === undefined ? script.invoker || t('fn.anonymous') : locationText(source)
  return { name, where: [script.functionName, locationText(script.url)].filter(part => part !== '' && part !== name).join(' · ') }
}

function decoded(url: string): string {
  try { return decodeURIComponent(url) }
  catch (_malformed) {
    // A stray percent sign in a path is shown as it is.
    return url
  }
}

/**
 * Name a profiled function; V8 marks its own states with parentheses.
 * @param name - V8 function name.
 * @param t - translator.
 * @returns the name to show.
 */
export function functionText(name: string, t: PerfTranslate): string {
  if (name === '') return t('fn.anonymous')
  if (name === '(garbage collector)') return t('fn.gc')
  if (name === '(program)') return t('fn.native')
  return name
}
