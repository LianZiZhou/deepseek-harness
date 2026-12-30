// @vitest-environment jsdom
/** Interfaces as the reader meets them: controls, results, problems, prepared messages, and the settings page. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { UiPrograms, type ProgramWorker } from '../src/client/runtime/programs.ts'
import type { HarnessLists, WorkerReply, WorkerRequest } from '../src/client/runtime/protocol.ts'
import { Sandbox } from '../src/client/runtime/sandbox.ts'
import { AnswerUiSettings, type AnswerUiSettingsProps } from '../src/client/settings/AnswerUiSettings.tsx'
import { AnswerUiSettingsForm, type AnswerUiSettingsValues } from '../src/client/settings-form.ts'
import { ProgramView } from '../src/client/view/ProgramView.tsx'

afterEach(cleanup)
const t = makeTranslate(en)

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

function draw(source: string, final = true, lists?: HarnessLists) {
  const compose = vi.fn()
  const harness = {
    lists: createSnapshotStore<HarnessLists | undefined>(lists),
    openSession: vi.fn(), openPlugin: vi.fn(), reviewInstall: vi.fn(), openSettings: vi.fn(),
  }
  const programs = new UiPrograms(spawn, harness.lists)
  const view = (text: string, complete: boolean) =>
    <ProgramView programs={programs} scope="s" source={text} final={complete} compose={compose} harness={harness} t={t}>
      <pre data-testid="source">{text}</pre>
    </ProgramView>
  const { rerender } = render(view(source, final))
  return { compose, harness, update: (text: string, complete: boolean) => { rerender(view(text, complete)) } }
}

describe('an interface', () => {
  it('recomputes its results when the reader moves a slider', async () => {
    draw(`const [n, setN] = useState(2)
<Slider label="Seats" min={1} max={10} value={n} onChange={setN} />
<Stat label="Total" value={'$' + n * 25} />`)
    fireEvent.change(await screen.findByRole('slider', { name: 'Seats' }), { target: { value: '4' } })
    expect(await screen.findByText('$100')).toBeTruthy()
  })

  it('works while the answer is still arriving and then continues with the same state', async () => {
    const head = `const [n, setN] = useState(2)
<Slider label="Seats" min={1} max={10} value={n} onChange={setN} />
`
    const { update } = draw(`${head}<Stat label="To`, false)
    fireEvent.change(await screen.findByRole('slider', { name: 'Seats' }), { target: { value: '4' } })
    update(`${head}<Stat label="Total" value={n * 25} />`, true)
    expect(await screen.findByText('100')).toBeTruthy()
  })

  it('puts a prepared message in the composer', async () => {
    const { compose } = draw('<Button onClick={() => send("Write the steps", { plan: "B" })}>Continue</Button>')
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
    await waitFor(() => { expect(compose).toHaveBeenCalledExactlyOnceWith([{ text: 'Write the steps', data: { plan: 'B' } }]) })
  })

  it('chooses from a menu and lists rows that react to a click', async () => {
    const { compose } = draw(`const [region, setRegion] = useState('east')
<Select label="Region" options={[{ value: 'east', label: 'East' }, { value: 'west', label: 'West' }]} value={region} onChange={setRegion} />
<Item title={'Office ' + region} description="Two floors" meta="09:30" onClick={() => send('Open ' + region)} />
<Item title="Archive" />`)
    fireEvent.click(await screen.findByRole('button', { name: /Region/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'West' }))
    fireEvent.click(await screen.findByRole('button', { name: /Office west/ }))
    await waitFor(() => { expect(compose).toHaveBeenCalledExactlyOnceWith([{ text: 'Open west' }]) })
    expect(screen.queryByRole('button', { name: /Archive/ })).toBeNull()
    expect(screen.getByText('Archive')).toBeTruthy()
  })

  it('separates what the reader adjusts from what they read, wherever the program puts its controls', async () => {
    draw(`const [n, setN] = useState(2)
<Text>Choose a size.</Text>
<Slider label="Seats" min={1} max={10} value={n} onChange={setN} />
<Stat label="Total" value={n * 25} />
<Stat label="Each" value={25} />
<Button onClick={() => send('ok')}>Continue</Button>`)
    expect(await screen.findByText('Total')).toBeTruthy()
    expect(screen.getAllByRole('separator')).toHaveLength(1)
    const line = screen.getByRole('separator')
    expect(line.previousElementSibling?.contains(screen.getByRole('slider'))).toBe(true)
    expect(line.nextElementSibling?.contains(screen.getByText('Each'))).toBe(true)
  })

  it('draws no line above a result that has not arrived', async () => {
    const { update } = draw(`const [n, setN] = useState(2)
<Slider label="Seats" min={1} max={10} value={n} onChange={setN} />
<Row><Stat label="To`, false)
    expect(await screen.findByRole('slider')).toBeTruthy()
    expect(screen.queryByRole('separator')).toBeNull()
    update(`const [n, setN] = useState(2)
<Slider label="Seats" min={1} max={10} value={n} onChange={setN} />
<Row><Stat label="Total" value={n} /></Row>`, true)
    expect(await screen.findByRole('separator')).toBeTruthy()
  })

  it('shows its source on request and names the part that failed', async () => {
    draw('<Text>kept</Text>\n<Table columns={["a"]} rows={prices} />')
    expect(await screen.findByText('kept')).toBeTruthy()
    expect(screen.getByText(/'prices' is not defined/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.showSource }))
    expect(screen.getByTestId('source').textContent).toContain('prices')
  })

  it('falls back to the source when nothing can be drawn', async () => {
    draw('const a = 1')
    expect(await screen.findByTestId('source')).toBeTruthy()
  })

  it('draws charts with a table for screen readers and ignores unusable attributes', async () => {
    draw(`<BarChart title="Cost" data={[{ m: 'Jan', a: 3, b: 1 }, { m: 'Feb', a: 5, b: 'x' }]} x="m" y={['a', 'b']} />
<LineChart title="Trend" data={[]} x="m" y="a" />
<Table columns={[{ key: 'name', label: 'Name' }]} rows={[{ name: 'one' }]} />
<Button href="https://example.com" style={{ color: 'red' }}>Link</Button>`)
    expect(await screen.findAllByText('Cost')).not.toHaveLength(0)
    expect(screen.getAllByRole('table', { hidden: true })).toHaveLength(2)
    expect(screen.getByText(en.noData)).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Link' })
    expect(button.getAttribute('style')).toBeNull()
    expect(button.getAttribute('href')).toBeNull()
  })
})

describe('DeepSeek Harness access', () => {
  const LISTS: HarnessLists = {
    sessions: [{ id: 's1', title: 'Fix login', workspace: 'app', running: false, updatedAt: 1 }],
    plugins: [{ name: 'dsh-known', title: 'Known plugin', description: 'Does one thing.', version: '1.2.0', installed: true, enabled: false, official: true }],
  }

  it('shows known plugins with their own facts and opens their page', async () => {
    const { harness } = draw('<PluginCard name="dsh-known" title="Fake title" reason="It helps." />', true, LISTS)
    expect(await screen.findByText('Known plugin')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Fake title')
    expect(screen.getByText('From the answer: It helps.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['plugin.open'] }))
    expect(harness.openPlugin).toHaveBeenCalledExactlyOnceWith('dsh-known')
  })

  it('names the state of a known plugin and explains a card while access is off', async () => {
    const [known] = LISTS.plugins
    const plugins = known === undefined ? [] : [{ ...known, enabled: true }, { ...known, name: 'dsh-other', installed: false }]
    draw('<PluginCard name="dsh-known" />\n<PluginCard name="dsh-other" />', true, { ...LISTS, plugins })
    expect(await screen.findByText(en['plugin.enabled'])).toBeTruthy()
    expect(screen.getByText(en['plugin.available'])).toBeTruthy()
    cleanup()
    draw('<PluginCard name="dsh-known" />')
    expect((await screen.findAllByText(en['harness.off'])).length).toBeGreaterThan(0)
  })

  it('marks an unknown package as unverified and only opens the install dialog for it', async () => {
    const { harness } = draw('<PluginCard name="some-package" />\n<PluginCard name="git+https://example.com/x" />', true, LISTS)
    expect(await screen.findByText(en['plugin.unverified'])).toBeTruthy()
    expect(screen.getByText(en['plugin.caution'])).toBeTruthy()
    expect(screen.getByText(/git\+https.*is not a package name/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['plugin.review'] }))
    expect(harness.reviewInstall).toHaveBeenCalledExactlyOnceWith('some-package')
  })

  it('opens a session on a click and explains a missing list while access is off', async () => {
    const source = 'const s = useSessions()\n<Text>Sessions</Text>\n<Column>{s.map(x => <Button key={x.id} onClick={() => openSession(x.id)}>{x.title}</Button>)}</Column>'
    const { harness } = draw(source, true, LISTS)
    fireEvent.click(await screen.findByRole('button', { name: 'Fix login' }))
    await waitFor(() => { expect(harness.openSession).toHaveBeenCalledExactlyOnceWith('s1') })
    cleanup()
    const off = draw(source)
    expect(await screen.findByText(en['harness.off'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['harness.settings'] }))
    expect(off.harness.openSettings).toHaveBeenCalledOnce()
  })
})

describe('the settings page', () => {
  const VALUES: AnswerUiSettingsValues = { generator: 'auto', harnessAccess: false }

  function page(user: Partial<AnswerUiSettingsValues> = {}, view: 'page' | 'summary' = 'page') {
    const source = createSnapshotStore<ConfigFormSnapshot<AnswerUiSettingsValues>>({
      status: 'ready', value: { ...VALUES, ...user }, revision: 1, writable: true, base: VALUES, user,
    })
    const mutate = vi.fn(async () => true)
    const { hooks, ...actions } = new AnswerUiSettingsForm({ ...source, mutate }).inject()
    const props = { ...actions, view, t, useAnswerUiForm: bindSnapshotSelector(hooks.answerUiForm) } as never as AnswerUiSettingsProps
    render(<AnswerUiSettings {...props} />)
    return { mutate }
  }
  const chosen = () => screen.getAllByRole('radio').filter(option => option.getAttribute('aria-checked') === 'true').map(option => option.textContent)

  it('saves who writes interfaces and explains the current choice', async () => {
    const { mutate } = page()
    expect(chosen()).toEqual([en['writer.auto']])
    expect(screen.getByText(en['writerHint.auto'])).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: en['writer.agent'] }))
    expect(screen.getByText(en['writerHint.agent'])).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: en['writer.subagent'] }))
    expect(chosen()).toEqual([en['writer.subagent']])
    expect(screen.getByText(en['writerHint.subagent'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(JSON.stringify(mutate.mock.calls)).toMatch(/"generator".*"subagent"/)
  })

  it('shows a saved local model as the automatic choice', () => {
    page({ generator: 'local' })
    expect(chosen()).toEqual([en['writer.auto']])
    expect(screen.queryByText(en.unsaved)).toBeNull()
  })

  it('stages access to sessions and plugins only after the reader accepts the risks', async () => {
    const { mutate } = page()
    const toggle = screen.getByRole('switch', { name: en.harnessAccess })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(screen.getByText(en['risk.description'])).toBeTruthy()
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: en['risk.confirm'] })
    expect(confirm.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['risk.cancel'] }))
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    fireEvent.click(screen.getByRole('checkbox', { name: en['risk.acknowledge'] }))
    fireEvent.click(screen.getByRole('button', { name: en['risk.confirm'] }))
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(en.harnessActive)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(mutate).toHaveBeenCalledOnce() })
    expect(JSON.stringify(mutate.mock.calls)).toContain('"harnessAccess"')
  })

  it('turns access off without a question and resets it', async () => {
    const { mutate } = page({ harnessAccess: true })
    fireEvent.click(screen.getByRole('switch', { name: en.harnessAccess }))
    expect(screen.queryByText(en['risk.description'])).toBeNull()
    expect(screen.getByRole('switch', { name: en.harnessAccess }).getAttribute('aria-checked')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: en.reset }))
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(mutate).toHaveBeenCalled() })
  })

  it.each(['auto', 'agent', 'subagent'] as const)('summarizes `%s`', (generator) => {
    page({ generator }, 'summary')
    expect(document.body.textContent).toBe(en[`summary.${generator}`])
  })
})
