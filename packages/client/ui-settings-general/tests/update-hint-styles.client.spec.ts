/** 更新提示在窄列中的收缩顺序，以及右侧栏对话中的隐藏规则。 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../src/client/UpdateHint.module.css', import.meta.url), 'utf8')

it('hides the hint in Conversations embedded in the right sidebar', () => {
  expect(css).toMatch(/\.anchor:is\(:global\(\[data-conversation-variant='embedded'\]\) \*\) \{\s*display: none;/)
})

it('shrinks the state before /restart, and the hint before the neighbouring readings', () => {
  expect(css).toMatch(/\.anchor \{[^}]*flex: 0 100000 auto;[^}]*flex-wrap: wrap;[^}]*overflow: clip;/)
  expect(css).toMatch(/\.anchor:focus-within \{\s*overflow: hidden;/)
  expect(css).toMatch(/\.state \{[^}]*text-overflow: ellipsis;/)
  expect(css).toMatch(/\.command \{\s*flex: none;/)
})
