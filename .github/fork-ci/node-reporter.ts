/** Vitest reporter that writes the seconds each finished test file took to the file named by `FORK_CI_REPORT`. */

import { writeFileSync } from 'node:fs'
import type { TestModule } from 'vitest/node'

export default class TimeReporter {
  onTestRunEnd(modules: readonly TestModule[]): void {
    const seconds = modules.map((module) => {
      const { environmentSetupDuration, prepareDuration, setupDuration, collectDuration, duration } = module.diagnostic()
      return [module.relativeModuleId, (environmentSetupDuration + prepareDuration + setupDuration + collectDuration + duration) / 1000] as const
    })
    writeFileSync(process.env.FORK_CI_REPORT!, JSON.stringify(Object.fromEntries(seconds)))
  }
}
