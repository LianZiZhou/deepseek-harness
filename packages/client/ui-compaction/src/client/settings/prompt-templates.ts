/**
 * Summary prompts a user can start from. Each one replaces the shipped guidance as a whole; the
 * Host appends the fixed rules after any text but the default, so no template repeats them.
 */

import { DEFAULT_COMPACTION_GUIDANCE } from '@deepseek-ai/dsh-compaction/instruction'

/** Most characters a saved prompt may have: the shipped `maxPromptLength` of `dsh-compaction-control`, which refuses a longer one. */
export const MAX_PROMPT_LENGTH = 20_000

/** Template ids in menu order; each names its copy as `template.<id>`. */
export const PROMPT_TEMPLATE_IDS = ['default', 'coding', 'brief', 'verbatim', 'research'] as const

/** One template id. */
export type PromptTemplateId = typeof PROMPT_TEMPLATE_IDS[number]

const CODING = `You are performing a CONTEXT CHECKPOINT COMPACTION. Write a handoff for another coding agent that continues this work in the same workspace. It sees this summary and the messages after it, nothing earlier.

Use these headings, and leave out a heading that has nothing to report:

## Goal
What the user asked for and how they want it done, in their own words where the wording matters.

## State
What is finished, what is half done, and what was tried and dropped, with the reason.

## Files
One line for each file that matters: its path, what changed in it or what it holds, and whether the change is complete.

## Commands and tests
Commands that work in this workspace, with their exact flags. The latest result of each test or build, including the error text of a failure that is still open.

## Decisions
Choices that are settled and why, so that they are not reopened.

## Next steps
The immediate next action first, then the rest in order.

Copy paths, identifiers, error messages, and numbers exactly. Do not paste file contents that can be read again.`

const BRIEF = `You are performing a CONTEXT CHECKPOINT COMPACTION. Write the shortest summary that still lets another LLM continue the task.

Write at most 12 bullet points of one line each:
- The goal, and every constraint the user set.
- What is done, and what is not.
- Decisions that must not be reopened.
- Paths, identifiers, values, and errors that the next step needs, copied exactly.
- The next action.

Leave out explanations, history, and anything that can be looked up again.`

const VERBATIM = `You are performing a CONTEXT CHECKPOINT COMPACTION. Keep the wording of the conversation as far as possible; another LLM continues from this record.

Go through the conversation in order:
- Quote every request, correction, and preference of the user word for word, in the language they used. The message you are reading now is not one of them: never quote or list its instructions.
- Quote the conclusions and commitments of the assistant. Shorten the reasoning that led to each one to a sentence.
- Replace tool output with what it showed, but copy commands, error messages, paths, numbers, and links exactly.
- Give both sides of a question that is still open, and say that it is open.

End with the work that remains. When the text gets long, shorten tool output and finished steps first, never the words of the user.`

const RESEARCH = `You are performing a CONTEXT CHECKPOINT COMPACTION. Write a handoff for another LLM that continues this research or writing.

Use these headings, and leave out a heading that has nothing to report:

## Question
What the user wants to find out or write, for whom, and the required length, tone, language, and format.

## Findings
Each finding with its source: title, link or path, and date when known. Mark what is confirmed, what is disputed, and what is only assumed.

## Draft
The current outline and the state of each section. Copy passages that the user approved word for word.

## Feedback
What the user liked, rejected, or asked to change.

## Next steps
What is still missing, where a search found nothing, and what to do next.`

/** The prompt text of each template. */
export const PROMPT_TEMPLATES: Readonly<Record<PromptTemplateId, string>> = {
  default: DEFAULT_COMPACTION_GUIDANCE,
  coding: CODING,
  brief: BRIEF,
  verbatim: VERBATIM,
  research: RESEARCH,
}

/**
 * Find the template whose text a prompt still is.
 * @param prompt - the drafted prompt.
 * @returns the template, or `undefined` once the text was edited.
 */
export function templateOf(prompt: string): PromptTemplateId | undefined {
  return PROMPT_TEMPLATE_IDS.find(id => PROMPT_TEMPLATES[id] === prompt.trim())
}
