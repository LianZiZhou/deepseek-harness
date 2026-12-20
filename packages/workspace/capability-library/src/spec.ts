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

/** Trust grants of one project's MCP servers: the definition digest each named server was trusted at. */
export const projectMcpTrust = z.object({
  servers: z.record(z.string(), z.object({ hash: z.string().regex(/^sha256:[0-9a-f]{64}$/) }).strict()),
}).strict()

/** Stored trust grants inferred from {@link projectMcpTrust}. */
export type StoredProjectMcpTrust = z.infer<typeof projectMcpTrust>

/**
 * The private layer: library-wide switches in the global slot, project overrides and project MCP trust grants keyed
 * by Workspace id, and daily call counts keyed by UTC day in `YYYY-MM-DD` form.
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
    project_mcp_trust: domainTable<WorkspaceId, StoredProjectMcpTrust>(projectMcpTrust),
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

/** Format version of a project's `.dsh/mcp.json`. */
export const PROJECT_MCP_VERSION = 1

const templateValue = z.string()
const stdioServer = z.object({
  transport: z.literal('stdio'),
  command: z.string().min(1),
  args: z.array(templateValue).default([]),
  env: z.record(z.string(), templateValue).default({}),
  cwd: z.string().min(1).optional(),
}).strict()
const httpServer = z.object({
  transport: z.literal('streamable-http'),
  url: z.url({ protocol: /^https?$/ }),
  headers: z.record(z.string(), templateValue).default({}),
}).strict()

/** A project's `.dsh/mcp.json`: servers keyed by `serverName`. */
export const projectMcpFile = z.object({
  version: z.literal(PROJECT_MCP_VERSION),
  servers: z.record(z.string(), z.discriminatedUnion('transport', [stdioServer, httpServer])).default({}),
}).strict()

/**
 * A Claude Code project `.mcp.json`. Read loosely: only the fields an import converts are typed, and conversion
 * reports every server it cannot take.
 */
export const claudeMcpFile = z.object({
  mcpServers: z.record(z.string(), z.object({
    type: z.string().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
  })),
})
