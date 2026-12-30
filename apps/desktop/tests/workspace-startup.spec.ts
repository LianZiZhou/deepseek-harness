import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { readWorkspaceStartup, writeWorkspaceStartup } from '../src/workspace-startup.ts'

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-workspace-startup-'))
  onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warn.mockRestore() })
  return { directory, warn }
}

it.each(['light', 'dark', 'system'] as const)('repeats a workspace startup with the %s theme until the welcome window is chosen', (theme) => {
  const { directory, warn } = fixture()
  expect(readWorkspaceStartup(directory)).toBeUndefined()
  writeWorkspaceStartup(directory, { theme })
  expect(readWorkspaceStartup(directory)).toEqual({ theme })
  writeWorkspaceStartup(directory, undefined)
  expect(readWorkspaceStartup(directory)).toBeUndefined()
  writeWorkspaceStartup(directory, undefined)
  expect(warn).not.toHaveBeenCalled()
})

it.each(['', 'null', '"dark"', '{}', '{"theme":"sepia"}', '{invalid'])('waits for the Host after an unreadable record: %s', (value) => {
  const { directory, warn } = fixture()
  writeWorkspaceStartup(directory, { theme: 'dark' })
  writeFileSync(join(directory, 'desktop', 'workspace-startup.json'), value)
  expect(readWorkspaceStartup(directory)).toBeUndefined()
  expect(warn).toHaveBeenCalledOnce()
})

it('keeps a write failure from blocking the launch', () => {
  const { directory, warn } = fixture()
  writeFileSync(join(directory, 'desktop'), 'not a directory')
  expect(() => { writeWorkspaceStartup(directory, { theme: 'dark' }) }).not.toThrow()
  expect(warn).toHaveBeenCalledOnce()
})
