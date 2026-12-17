import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const script = resolve(root, 'scripts/build-exe-for-python-sdk.ts')

describe('Python runtime executable assets', () => {
  it('packages the dynamically resolved web frontend distribution', () => {
    const result = spawnSync(process.execPath, [
      '--import',
      'tsx/esm',
      script,
      '--skip-build',
      '--dry-run',
      '--targets=node24-macos-arm64',
    ], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, npm_execpath: 'C:\\tools\\pnpm.cjs' },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('node_modules/@deepseek-ai/dsh-web-frontend/dist/**/*')
    expect(result.stdout).toContain('node_modules/@deepseek-ai/dsh-*/**/*.{svg,png,jpg,jpeg,webp}')
    expect(result.stdout).not.toContain('skill-badge/assets/**/*')
    expect(result.stdout).toContain('node_modules/@deepseek-ai/dsh-sandbox-windows-acl/assets/**/*')
    expect(result.stdout).not.toContain('node_modules/**/*.py')
    // skill-office reads its SKILL.md files from the package's assets directory.
    expect(result.stdout).toContain('"node_modules/**/*.md"')
  })

  it('omits the sherpa-onnx binding and its native platform packages from the archive', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx/esm', script, '--skip-build', '--dry-run', '--targets=node24-linux-x64'], {
      cwd: root,
      encoding: 'utf8',
    })

    expect(result.status).toBe(0)
    const patch = /\[dry-run\] patch \S+ with (\{.*\})$/m.exec(result.stdout)?.[1]
    const ignore = (JSON.parse(patch ?? '{}') as { pkg?: { ignore?: string[] } }).pkg?.ignore
    expect(ignore).toEqual(expect.arrayContaining(['**/node_modules/sherpa-onnx-node/**', '**/node_modules/sherpa-onnx-*/**']))
  })
})
