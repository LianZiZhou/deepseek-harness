// @vitest-environment jsdom
/** The navigation icon of the compaction page. */

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CompactionSettingsIcon } from '../src/client/settings/CompactionSettingsIcon.tsx'

afterEach(cleanup)

const props = (active: boolean) => ({ size: 16, active }) as Parameters<typeof CompactionSettingsIcon>[0]

it('draws the compaction glyph, heavier for the open page', () => {
  const { container, rerender } = render(<CompactionSettingsIcon {...props(false)} />)
  expect(container.querySelector('svg')?.dataset['icon']).toBe('dsw-icon-api-outline-regular')
  rerender(<CompactionSettingsIcon {...props(true)} />)
  expect(container.querySelector('svg')?.dataset['icon']).toBe('dsw-icon-api-outline-medium')
})
