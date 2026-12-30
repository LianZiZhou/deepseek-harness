import { strToU8, zipSync } from 'fflate'

/** One event of a test log, before its sequence number and time are filled in. */
export interface TestEvent { readonly type: string; readonly data: unknown; readonly surfaceOp?: 'append' }

export const ROOT = 'exported-root'
export const CHILD = 'exported-child'
/** Directory of a Windows exporter, which POSIX hosts do not accept as an absolute path. */
const EXPORTED_CWD = 'C:\\exported\\project'
export const BASE = 1_783_952_000_000

export const userMessage = (text: string, id: string, extra: readonly object[] = []) =>
  ({ role: 'user', id, source: { kind: 'user' }, content: [{ type: 'text', text }, ...extra] })

/** Serialize one exported log. */
export function log(header: object, events: readonly TestEvent[], version = 4): Uint8Array {
  const rows = [
    { type: 'session', version, createdAt: BASE, cwd: EXPORTED_CWD, isSeeded: false, delegationDepth: 0, ...header },
    ...events.map((event, seq) => ({ seq, time: BASE + seq, ...event })),
  ]
  return strToU8(rows.map(row => JSON.stringify(row)).join('\n') + '\n')
}

const systemMessage: TestEvent = {
  type: 'system/message', surfaceOp: 'append', data: {
    turn: 1, step: 1, message: { role: 'system', id: 'system-1', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'system' }] },
  },
}

/** One finished turn that answers `text`. */
export function turn(number: number, text: string, extra: readonly object[] = []): TestEvent[] {
  const at = { turn: number, step: 1 }
  return [
    { type: 'turn/start', data: { turn: number } },
    { type: 'step/start', data: at },
    ...number === 1 ? [systemMessage] : [],
    { type: 'user/message', surfaceOp: 'append', data: userMessage(text, `user-${number}`, extra) },
    {
      type: 'assistant/message', surfaceOp: 'append', data: {
        ...at, stream: [], message: {
          role: 'assistant', id: `assistant-${number}`, source: { kind: 'model', provider: 'mock', model: 'mock' },
          content: [{ type: 'text', text: `answer to ${text}` }],
        },
      },
    },
    { type: 'step/end', data: at },
    { type: 'turn/end', data: { turn: number, reason: { kind: 'completed' } } },
  ]
}

/** Archive with one root log and the given extra entries. */
export const archive = (events: readonly TestEvent[], extra: Record<string, Uint8Array> = {}, header: object = {}): Uint8Array =>
  zipSync({ 'session.v4.jsonl': log({ id: ROOT, ...header }, events), ...extra })
