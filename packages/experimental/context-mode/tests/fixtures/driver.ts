#!/usr/bin/env node
/** Test driver that sends one turn through the Headless Loader composition with context-mode. */

import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { runFixtureTurn } from '@deepseek-ai/dsh-loader-smoke'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('context-mode driver requires a config path')

const ctx = await bootProductionProfile({
  binName: 'context-mode-e2e',
  profile: 'headless',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
})
try {
  await runFixtureTurn(ctx, { task: 'read the build log' })
} finally {
  await ctx.fiber.dispose()
}
