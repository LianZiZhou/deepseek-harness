import type { CapabilityItemView } from '@deepseek-ai/dsh-api-remotes/client'

/** A listed item with the defaults of a present, library-enabled, user-installed entry. */
export function item(kind: 'skill' | 'mcp', name: string, patch: Partial<CapabilityItemView> = {}): CapabilityItemView {
  return {
    kind, name, source: { kind: 'unknown' }, scope: 'global', bundled: false, removable: kind === 'skill', present: true,
    globalEnabled: true, overrides: {}, effective: true, calls: 0, ...patch,
  }
}
