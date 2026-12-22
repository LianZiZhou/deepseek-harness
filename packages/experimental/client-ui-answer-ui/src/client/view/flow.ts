/** Groups the elements of a vertical layout by what the reader does with them, so a program needs no layout of its own. */
import type { UiElement, UiNode } from '../runtime/protocol.ts'

/** What the reader does with an element. `block` elements are laid out one by one; the others share a container. */
export type Role = 'control' | 'stat' | 'item' | 'plugin' | 'action' | 'inline' | 'text' | 'block'

/** One element or text with a key that survives changes to its siblings. */
export interface Placed {
  readonly key: string
  readonly node: UiElement | string
}

/** Consecutive elements of one role. */
export interface Group {
  readonly key: string
  readonly role: Role
  readonly members: readonly Placed[]
}

const ROLES: ReadonlyMap<string, Role> = new Map(Object.entries<Role>({
  Slider: 'control', NumberInput: 'control', TextInput: 'control', Select: 'control', Segmented: 'control', Switch: 'control', Checkbox: 'control',
  Stat: 'stat', Item: 'item', PluginCard: 'plugin', Button: 'action', button: 'action',
  Text: 'text', p: 'text', Heading: 'text', h1: 'text', h2: 'text', h3: 'text', h4: 'text',
  Badge: 'inline', strong: 'inline', b: 'inline', em: 'inline', i: 'inline', code: 'inline', br: 'inline', span: 'inline', a: 'inline', small: 'inline',
}))

/** Layout elements that draw nothing of their own. */
const LAYOUTS: ReadonlySet<string> = new Set(['Row', 'Column', 'Grid', 'Card', 'div', 'section'])

/** Roles whose neighbors stay separate containers. */
const SINGLE: ReadonlySet<Role> = new Set(['text', 'block'])

/**
 * Tell an element from text and lists.
 * @param node - any node of a tree.
 * @returns whether the node is an element.
 */
export const isElement = (node: UiNode): node is UiElement => typeof node === 'object' && node !== null && !Array.isArray(node)

/** Whether a layout has no content yet, as while its first child is still being written. */
const isBlank = (node: UiElement): boolean =>
  LAYOUTS.has(node.t) && (node.p.title ?? '') === '' && placed(node.c).every(({ node: child }) => typeof child === 'string' && child.trim() === '')

/**
 * Read an element's role.
 * @param node - an element or text.
 * @returns the role; unknown elements are blocks.
 */
export function roleOf(node: UiElement | string): Role {
  if (typeof node === 'string') return 'inline'
  return ROLES.get(node.t) ?? 'block'
}

/**
 * List the elements of nested child lists. A key names the element's place in the source, so an element keeps its state
 * when a sibling appears or disappears.
 * @param nodes - child nodes.
 * @param path - key prefix of the enclosing lists.
 * @returns the elements and texts in order, without layouts that have no content.
 */
export function placed(nodes: readonly UiNode[], path = ''): readonly Placed[] {
  return nodes.flatMap((node, index): readonly Placed[] => {
    if (node === null || node === '') return []
    if (typeof node === 'string') return [{ key: `${path}${index}`, node }]
    if (isElement(node) && isBlank(node)) return []
    return isElement(node) ? [{ key: node.k === undefined ? `${path}${index}` : `${path}$${node.k}`, node }] : placed(node, `${path}${index}.`)
  })
}

/**
 * Group consecutive elements of one role.
 * @param members - elements in order.
 * @returns the groups in order; each takes its first member's key.
 */
export function grouped(members: readonly Placed[]): readonly Group[] {
  const groups: { key: string; role: Role; members: Placed[] }[] = []
  for (const member of members) {
    const role = roleOf(member.node)
    const open = groups.at(-1)
    if (open?.role === role && !SINGLE.has(role)) open.members.push(member)
    // Spaces between two elements are not content of their own.
    else if (typeof member.node !== 'string' || member.node.trim() !== '') groups.push({ key: member.key, role, members: [member] })
  }
  return groups
}

/**
 * Decide whether a line separates a group from the one above it: between what the reader adjusts and what they read.
 * @param groups - all groups of the layout.
 * @param index - the lower group.
 * @returns whether to draw the line.
 */
export function isDivided(groups: readonly Group[], index: number): boolean {
  const above = groups[index - 1]?.role
  const role = groups[index]?.role
  if (above === undefined || role === 'action') return false
  if (above === 'control') return role !== 'control'
  // An introduction belongs to the controls below it.
  return role === 'control' && groups.slice(0, index).some(group => group.role !== 'text' && group.role !== 'inline')
}
