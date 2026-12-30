// @vitest-environment jsdom
/** The tool row and the end of a turn: live text, result, failure, and one interface per call. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { afterEach, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { UiPrograms, type ProgramWorker } from '../src/client/runtime/programs.ts'
import type { HarnessLists, WorkerReply, WorkerRequest } from '../src/client/runtime/protocol.ts'
import { Sandbox } from '../src/client/runtime/sandbox.ts'
import { GeneratedTail, RenderUiRow, UiFence, type GeneratedTailProps, type RenderUiRowProps, type UiFenceProps } from '../src/client/view/placements.tsx'

afterEach(cleanup)

function spawn(): ProgramWorker {
  const sandbox = new Sandbox({ memoryBytes: 32 * 1024 * 1024, runMs: 10_000, maxNodes: 4_000 })
  const worker: ProgramWorker = {
    onmessage: null, onerror: null, terminate() {},
    postMessage(request: WorkerRequest) {
      void sandbox.handle(request).then((data) => {
        act(() => { worker.onmessage?.call({} as Worker, { data } as MessageEvent<WorkerReply>) })
      })
    },
  }
  return worker
}

function fixture() {
  const lists = createSnapshotStore<HarnessLists | undefined>(undefined)
  const settled = createSnapshotStore<ReadonlySet<string>>(new Set())
  const stop = vi.fn()
  let send = (_text: string): void => {}
  const follow = vi.fn((_callId: string, onText: (text: string) => void) => { send = onText; return stop })
  const shared = {
    programs: new UiPrograms(spawn, lists), session: 's', compose: vi.fn(), t: makeTranslate(en), settled, follow,
    harness: { lists, openSession: vi.fn(), openPlugin: vi.fn(), reviewInstall: vi.fn(), openSettings: vi.fn() },
    useSettledInterfaces: bindSnapshotSelector(settled),
  }
  const row = (phase: string, block: object, inspect?: () => void) => <RenderUiRow {...{ ...shared, callId: 'c1', phase, block, inspect } as never as RenderUiRowProps} />
  const tail = (interfaces?: readonly object[]) =>
    <GeneratedTail {...{ ...shared, turn: { data: { get: () => interfaces && { interfaces } } } } as never as GeneratedTailProps} />
  return { shared, settled, follow, stop, row, tail, live: (text: string) => { act(() => { send(text) }) } }
}

const ARGS = PartialArguments.fromObject({ title: 'Loan', brief: 'compare' })
const meta = (source: string) => ({ answerUi: { source, elapsedMs: 61_400 } })

it('draws a fence and keeps its code block as the source', async () => {
  const { shared } = fixture()
  render(<UiFence {...{ ...shared, code: '<Text>from a fence</Text>', streaming: false, children: <pre>code</pre> } as never as UiFenceProps} />)
  expect(await screen.findByText('from a fence')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.showSource }))
  expect(screen.getByText('code')).toBeTruthy()
})

it('draws the text of a call from its arguments to its result, while the model still writes the next call', async () => {
  const f = fixture()
  const { container, rerender } = render(f.row('preparing', { args: PartialArguments.fromText('{"tit') }))
  expect(container.firstElementChild?.getAttribute('data-state')).toBe('running')
  rerender(f.row('preparing', { args: ARGS }))
  expect(container.textContent).toContain('Loan')
  f.live('<Text>first part</Text>\n<Text>sec')
  expect(await screen.findByText('first part')).toBeTruthy()
  rerender(f.row('start', { args: ARGS }))
  expect(f.follow).toHaveBeenCalledOnce()
  expect(f.stop).not.toHaveBeenCalled()

  rerender(f.row('result', { args: ARGS, content: [], meta: meta('<Text>complete</Text>') }))
  expect(f.stop).toHaveBeenCalledOnce()
  expect(await screen.findByText('complete')).toBeTruthy()
  expect(container.firstElementChild?.getAttribute('data-state')).toBe('ok')
  expect(container.textContent).toContain('61')
  fireEvent.click(screen.getByRole('button', { name: en.showSource }))
  expect(container.querySelector('pre')?.textContent).toContain('<Text>complete</Text>')
})

it('shows why a call failed and opens its details', () => {
  const f = fixture()
  const inspect = vi.fn()
  const { container } = render(f.row('result', { isError: true, args: PartialArguments.EMPTY, content: [{ type: 'text', text: 'The model is not prepared' }, { type: 'image' }] }, inspect))
  expect(container.firstElementChild?.getAttribute('data-state')).toBe('error')
  fireEvent.click(screen.getByText(en['row.title']))
  expect(screen.getByText('The model is not prepared')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['row.inspect'] }))
  expect(inspect).toHaveBeenCalledOnce()
})

it('moves a finished interface below the answer and back when the turn leaves the page', async () => {
  const f = fixture()
  const result = f.row('result', { args: PartialArguments.EMPTY, content: [], meta: meta('<Text>shown once</Text>') })
  const { rerender } = render(<>{result}{f.tail()}</>)
  expect(await screen.findByText('shown once')).toBeTruthy()
  rerender(<>{result}{f.tail([{ callId: 'c1', source: '<Text>shown once</Text>', elapsedMs: 5 }])}</>)
  expect(await screen.findAllByText('shown once')).toHaveLength(1)
  expect([...f.settled.getSnapshot()]).toEqual(['c1'])
  rerender(<>{result}{f.tail([])}</>)
  expect(f.settled.getSnapshot().size).toBe(0)
  expect(await screen.findAllByText('shown once')).toHaveLength(1)
})
