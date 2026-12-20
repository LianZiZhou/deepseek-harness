/**
 * The private layer's storage domain and the shared layer's file schema. Both schemas validate at the durability
 * boundary: a stored record or a project file that fails them is refused, never partially read.
 * @module @deepseek-ai/dsh-capability-library/src/spec
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

const override = z.enum(['on', 'off'])

/** One project's overrides by item name, as both layers store them. */
export const capabilityOverrides = z.object({
  skills: z.record(z.string(), override),
  mcp: z.record(z.string(), override),
}).strict()

/** Stored project overrides inferred from {@link capabilityOverrides}. */
export type StoredOverrides = z.infer<typeof capabilityOverrides>

/** Library-wide switches; an item absent from its map is enabled. */
export const capabilityGlobalState = z.object({
  skills: z.record(z.string(), z.object({ enabled: z.boolean() }).strict()),
  mcp: z.record(z.string(), z.object({ enabled: z.boolean() }).strict()),
}).strict()

/** Stored library-wide switches inferred from {@link capabilityGlobalState}. */
export type StoredGlobalState = z.infer<typeof capabilityGlobalState>

/** Call counts of one UTC day by item name. */
export const capabilityUsageDay = z.object({
  skills: z.record(z.string(), z.number().int().nonnegative()),
  mcp: z.record(z.string(), z.number().int().nonnegative()),
}).strict()

/** Stored day of call counts inferred from {@link capabilityUsageDay}. */
export type StoredUsageDay = z.infer<typeof capabilityUsageDay>

/**
 * The private layer: library-wide switches in the global slot, project overrides keyed by Workspace id, and daily
 * call counts keyed by UTC day in `YYYY-MM-DD` form.
 */
export const capabilityLibraryDomainSpec = defineDomain({
  name: 'capability_library',
  version: 1,
  global: {
    schema: capabilityGlobalState,
    initial: { skills: {}, mcp: {} },
  },
  tables: {
    projects: domainTable<WorkspaceId, StoredOverrides>(capabilityOverrides),
    usage: domainTable<string, StoredUsageDay>(capabilityUsageDay),
  },
})

/** Format version of the shared layer file. */
export const SHARED_LAYER_VERSION = 1

/** The shared layer file `<projectRoot>/.dsh/capabilities.json`. */
export const sharedLayerFile = z.object({
  version: z.literal(SHARED_LAYER_VERSION),
  skills: z.record(z.string(), override).default({}),
  mcp: z.record(z.string(), override).default({}),
}).strict()
