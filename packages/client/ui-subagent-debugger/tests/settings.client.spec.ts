/** Browser preference values stay equal to the Host package's values. */

import { describe, expect, it } from 'vitest'
import * as host from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import * as browser from '../src/client/settings.ts'

describe('browser debugger settings', () => {
  it('use the Host namespace and defaults', () => {
    expect(browser.SUBAGENT_DEBUGGER_SETTINGS_NAMESPACE).toBe(host.SUBAGENT_DEBUGGER_SETTINGS_NAMESPACE)
    expect(browser.DEFAULT_SUBAGENT_DEBUGGER_SETTINGS).toEqual(host.DEFAULT_SUBAGENT_DEBUGGER_SETTINGS)
  })
})
