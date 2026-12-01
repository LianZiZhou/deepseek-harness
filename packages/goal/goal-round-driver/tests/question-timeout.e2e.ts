import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { decodeGoalChange } from '@deepseek-ai/dsh-goal'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const binScript = fileURLToPath(new URL('./fixtures/question-timeout-driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/question-timeout.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

async function jsonlFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const paths = await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return jsonlFiles(path)
    return entry.isFile() && entry.name.endsWith('.jsonl') ? [path] : []
  }))
  return paths.flat()
}

/**
 * Run the fixture turn in the production headless profile and keep the process
 * alive until the driver starts the next goal round and its turn ends, or the
 * goal stops receiving automatic rounds.
 */
async function runQuestionTimeout(label: string, pause: 'on' | 'off'): Promise<{
  readonly output: unknown
  readonly events: readonly SessionEvent[]
}> {
  let events: SessionEvent[] = []
  const { stdout, stderr } = await runLoaderSmoke({
    label,
    tempDirPrefix: `${label}-e2e-`,
    binScript,
    libBinScript: binScript,
    configPath,
    binArgs: [configPath, 'release the build'],
    tsconfigPath: repoTsconfig,
    env: { GOAL_QUESTION_TIMEOUT_PAUSE: pause },
    inspect: async (cwd) => {
      const logs = await jsonlFiles(join(cwd, '.sessions'))
      expect(logs).toHaveLength(1)
      const lines = (await readFile(logs[0] as string, 'utf8')).trimEnd().split('\n')
      events = lines.slice(1).map(line => JSON.parse(line) as SessionEvent)
    },
  })
  expect(stderr).toBe('')
  const result = JSON.parse(stdout.trimEnd().split('\n').at(-1) ?? '') as Record<string, unknown>
  expect(result).toMatchObject({ type: 'result' })
  return { output: result['output'], events }
}

/** Durable goal operations with the resulting phase. */
function goalOperations(events: readonly SessionEvent[]): string[] {
  return events.flatMap((event) => {
    if (event.type !== 'goal/change') return []
    const change = decodeGoalChange(event.data)
    if (change === undefined) return []
    return 'goal' in change ? [`${change.operation}:${change.goal.phase}`] : [change.operation]
  })
}

/** Admitted automatic goal-round prompts. */
function goalRounds(events: readonly SessionEvent[]): SessionEvent[] {
  return events.filter(event => event.type === 'user/message'
    && event.data.source.kind === 'goal' && event.data.source.round > 0)
}

describe('question timeout through the production headless profile and process', () => {
  it('pauses the armed goal when a timed question gets no answer, so no goal round repeats it', async () => {
    const { output, events } = await runQuestionTimeout('goal-question-timeout', 'on')

    expect(output).toContain('"pending":true')
    expect(goalOperations(events)).toEqual(['create:active', 'pause:paused'])
    expect(events.filter(event => event.type === 'turn/end').map(event =>
      event.type === 'turn/end' ? event.data.reason.kind : undefined)).toEqual(['completed'])
    expect(goalRounds(events)).toHaveLength(0)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)

  it('starts a goal round that repeats the question when the pause is configured off', async () => {
    const { events } = await runQuestionTimeout('goal-question-timeout-off', 'off')

    expect(goalOperations(events)).toEqual(['create:active'])
    expect(goalRounds(events)).toHaveLength(1)
    const questions = events.filter(event => event.type === 'tool/call' && event.data.name === 'ask_user_question')
    expect(questions).toHaveLength(2)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
