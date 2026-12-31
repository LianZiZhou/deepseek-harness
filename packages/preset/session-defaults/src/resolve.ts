/**
 * 分层默认值的解析：排出参与的层，逐字段合并，并给出每个字段的来源和冲突，以及编辑设置时用到的操作。
 * 纯函数，不依赖 Cordis，Host 应用默认值和客户端预览调用同一份实现。
 * @module @deepseek-ai/dsh-session-defaults/resolve
 */
export { conflictsOf, DEFAULTS_FIELDS, resolveDefaults, sameRoute, sourcesOf } from './merge.ts'
export { planLayers, type PlannedLayers } from './plan.ts'
export { capabilityOrder, DEFAULT_ORDER, hasDefaults, isEmptyLayer, orderProblem, tidySettings, valuesAt, withValuesAt } from './settings.ts'
export { layersUsing, withoutTarget, withTarget, type DefaultsTarget, type TargetUse } from './targets.ts'
