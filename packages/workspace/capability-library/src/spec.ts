/**
 * The private layer's storage domain and the shared layer's file schema. Both schemas validate at the durability
 * boundary: a stored record or a project file that fails them is refused, never partially read.
 * @module @deepseek-ai/dsh-capability-library/src/spec
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

const override = z.enum(['on', 'off'])

/** One layer's overrides by item name, as the private, shared, and group layers store them. */
export const capabilityOverrides = z.object({
  skills: z.record(z.string(), override),
  mcp: z.record(z.string(), override),
}).strict()

/** Stored overrides of one layer inferred from {@link capabilityOverrides}. */
export type StoredOverrides = z.infer<typeof capabilityOverrides>

/** Library-wide switches; an item absent from its map is enabled. */
export const capabilityGlobalState = z.object({
  skills: z.record(z.string(), z.object({ enabled: z.boolean() }).strict()),
  mcp: z.record(z.string(), z.object({ enabled: z.boolean() }).strict()),
}).strict()

/** Stored library-wide switches inferred from {@link capabilityGlobalState}. */
export type StoredGlobalState = z.infer<typeof capabilityGlobalState>

/** Call counts of one UTC day or hour by item name. */
export const capabilityUsageDay = z.object({
  skills: z.record(z.string(), z.number().int().nonnegative()),
  mcp: z.record(z.string(), z.number().int().nonnegative()),
}).strict()

/** Stored day of call counts inferred from {@link capabilityUsageDay}. */
export type StoredUsageDay = z.infer<typeof capabilityUsageDay>

/** Where the library copied one Skill folder from, and the digest of its files as copied. */
export const skillInstall = z.object({
  directory: z.string(),
  name: z.string(),
  origin: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('git'), url: z.string(), ref: z.string().optional(), path: z.string(), commit: z.string(),
    }).strict(),
    z.object({ kind: z.literal('directory'), path: z.string() }).strict(),
  ]),
  digest: z.string(),
  installedAt: z.number(),
  updatedAt: z.number(),
}).strict()

/** Stored Skill installation inferred from {@link skillInstall}. */
export type StoredSkillInstall = z.infer<typeof skillInstall>

/** The Skill folders one repository held when the user last opened it, and the names a later check found beside them. */
export const skillRepository = z.object({
  url: z.string(), ref: z.string().optional(), commit: z.string(), known: z.array(z.string()), added: z.array(z.string()),
}).strict()

/** Stored repository listing inferred from {@link skillRepository}. */
export type StoredSkillRepository = z.infer<typeof skillRepository>

/** What the library does by itself, and when it last did it. */
export const libraryUpkeep = z.object({ autoUpdate: z.boolean(), checkedAt: z.number().optional() }).strict()

/** Stored upkeep choices inferred from {@link libraryUpkeep}. */
export type StoredLibraryUpkeep = z.infer<typeof libraryUpkeep>

/** An image the user chose for one item, as a `data:` URL. */
export const itemIcon = z.object({ image: z.string() }).strict()

/** Stored icon inferred from {@link itemIcon}. */
export type StoredItemIcon = z.infer<typeof itemIcon>

/** Tools of one MCP server that the user switched off, by their name on the server. */
export const mcpToolSwitches = z.object({ off: z.array(z.string()) }).strict()

/** Stored tool switches inferred from {@link mcpToolSwitches}. */
export type StoredMcpToolSwitches = z.infer<typeof mcpToolSwitches>

/** When the library first listed one configured MCP server, in Unix milliseconds. */
export const mcpServerSeen = z.object({ at: z.number() }).strict()

/** Stored first listing inferred from {@link mcpServerSeen}. */
export type StoredMcpServerSeen = z.infer<typeof mcpServerSeen>

/** Trust grants of one project's MCP servers: the definition digest each named server was trusted at. */
export const projectMcpTrust = z.object({
  servers: z.record(z.string(), z.object({ hash: z.string().regex(/^sha256:[0-9a-f]{64}$/) }).strict()),
}).strict()

/** Stored trust grants inferred from {@link projectMcpTrust}. */
export type StoredProjectMcpTrust = z.infer<typeof projectMcpTrust>

/**
 * The private layer: library-wide switches in the global slot, project overrides and project MCP trust grants keyed
 * by Workspace id, overrides of workspace groups keyed by group id, daily call counts keyed by UTC day in
 * `YYYY-MM-DD` form and hourly ones by `YYYY-MM-DDTHH`, Skill installations and repository listings keyed by a digest of
 * the folder or remote, user icons keyed by `<kind>:<name>`, MCP tool switches and first listings keyed by server name,
 * and the upkeep choices under `skills`.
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
    groups: domainTable<WorkspaceGroupId, StoredOverrides>(capabilityOverrides),
    usage: domainTable<string, StoredUsageDay>(capabilityUsageDay),
    usage_hours: domainTable<string, StoredUsageDay>(capabilityUsageDay),
    project_mcp_trust: domainTable<WorkspaceId, StoredProjectMcpTrust>(projectMcpTrust),
    skill_installs: domainTable<string, StoredSkillInstall>(skillInstall),
    skill_repositories: domainTable<string, StoredSkillRepository>(skillRepository),
    item_icons: domainTable<string, StoredItemIcon>(itemIcon),
    mcp_tool_switches: domainTable<string, StoredMcpToolSwitches>(mcpToolSwitches),
    mcp_servers_seen: domainTable<string, StoredMcpServerSeen>(mcpServerSeen),
    upkeep: domainTable<'skills', StoredLibraryUpkeep>(libraryUpkeep),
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
