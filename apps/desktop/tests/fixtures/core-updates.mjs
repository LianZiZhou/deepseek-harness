/** 只操作核心更新的协调器视图，供不涉及热更新的 Electron 场景使用。 */

/**
 * @param coordinator - 没有热更新的更新协调器。
 * @returns 核心更新的状态和操作；`check` 返回失败的检查，否则返回检查后的状态。
 */
export function coreUpdates(coordinator) {
  return {
    get state() { return coordinator.state('core') },
    check: async manual => (await coordinator.check(manual)).failure ?? coordinator.state('core'),
    download: version => coordinator.download('core', version),
    install: version => coordinator.install('core', version),
    dispose: () => { coordinator.dispose() },
  }
}
