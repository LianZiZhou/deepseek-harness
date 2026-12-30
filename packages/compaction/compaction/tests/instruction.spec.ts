import { describe, expect, it } from 'vitest'
import {
  COMPACTION_RULES, compactionInstruction, DEFAULT_COMPACTION_GUIDANCE,
} from '@deepseek-ai/dsh-compaction/instruction'

/** The directive sent when the user chose nothing, byte for byte. */
const SHIPPED_DIRECTIVE = `You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:
- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done (clear next steps)
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work.
`

describe('summarization directive', () => {
  it('stays byte-identical when the user chose nothing', () => {
    expect(compactionInstruction()).toBe(SHIPPED_DIRECTIVE)
  })

  it.each([
    { guidance: undefined, request: undefined },
    { guidance: '', request: '' },
    { guidance: ' \n', request: '\t ' },
    { guidance: DEFAULT_COMPACTION_GUIDANCE },
  ])('reads %j as no choice', (options) => {
    expect(compactionInstruction(options)).toBe(SHIPPED_DIRECTIVE)
  })

  it('adds the rules after guidance the user wrote', () => {
    expect(compactionInstruction({ guidance: '  Write in German.\n' })).toBe(`Write in German.\n\n${COMPACTION_RULES}\n`)
  })

  it('places the request for one compaction after the guidance and before any rules', () => {
    expect(compactionInstruction({ request: ' keep the test names ' })).toBe(
      `${DEFAULT_COMPACTION_GUIDANCE}\n\nThe user asked for this in the current compaction:\nkeep the test names\n`,
    )
    expect(compactionInstruction({ guidance: 'Be brief.', request: 'drop the logs' })).toBe(
      `Be brief.\n\nThe user asked for this in the current compaction:\ndrop the logs\n\n${COMPACTION_RULES}\n`,
    )
  })
})
