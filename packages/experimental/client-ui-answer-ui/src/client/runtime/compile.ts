/** Compiles a `ui` program prefix to JavaScript for the sandbox, containing each mistake to the expression that made it. */
import { parse, type Node } from 'acorn'
import { transform } from 'sucrase'
import { splitProgram, type Cell } from './split.ts'

/** One program prefix ready for the sandbox. */
export interface CompiledProgram {
  readonly script: string
  /** Number of top-level interface roots in each block. */
  readonly counts: readonly number[]
  /** Syntax problems of each block, one message per piece that did not compile. */
  readonly problems: readonly (readonly string[])[]
}

/** Syntax tree node with its children reachable by key. */
type SyntaxNode = Node & Readonly<Record<string, unknown>>

interface CompiledCell {
  readonly code: string
  /** Whether the code is an expression whose value belongs in the interface. */
  readonly root: boolean
  /** Names the piece declares for the whole program. */
  readonly names: readonly string[]
  readonly problem?: string
}

const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string' && 'start' in value

function parseScript(code: string): SyntaxNode {
  const program: unknown = parse(code, { ecmaVersion: 'latest' })
  /* v8 ignore next -- acorn returns the program's node or throws */
  if (!isNode(program)) throw new Error('The program has no syntax tree')
  return program
}

function childNodes(node: SyntaxNode): SyntaxNode[] {
  const found: SyntaxNode[] = []
  for (const value of Object.values(node)) {
    if (isNode(value)) found.push(value)
    else if (Array.isArray(value)) found.push(...value.filter(isNode))
  }
  return found.toSorted((left, right) => left.start - right.start)
}

/** Function that JSX compiles to; `guest.ts` provides it. A program is unlikely to declare a name with `$`. */
const ELEMENT = '$h'

const nameOf = (value: unknown): string | undefined =>
  isNode(value) && value.type === 'Identifier' && typeof value.name === 'string' ? value.name : undefined

/** Names that a program's declarations add to its scope; other statements add none. */
function declaredNames(program: SyntaxNode): string[] {
  const bound = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(bound)
    if (!isNode(value)) return []
    const name = nameOf(value)
    // Array elements, object properties, a property's value, a name with a default, or a rest element.
    return name === undefined ? bound(value.elements ?? value.properties ?? value.value ?? value.left ?? value.argument) : [name]
  }
  return childNodes(program).flatMap((statement) => {
    if (statement.type === 'VariableDeclaration') return childNodes(statement).flatMap(({ id }) => bound(id))
    return statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration' ? bound(statement.id) : []
  })
}

/** Values that cannot throw, or whose own parts are guarded. */
function isSafe(node: SyntaxNode): boolean {
  return node.type === 'Literal' || node.type.includes('Function') || node.type === 'SpreadElement'
    || node.type === 'CallExpression' && nameOf(node.callee) === ELEMENT
}

/**
 * Wrap each computed child and attribute of an element, so an expression that throws leaves a gap instead of
 * removing the whole root. A component name nobody declared renders its children.
 */
function guard(code: string): string {
  const guarded = new Set<SyntaxNode>()
  const components = new Map<SyntaxNode, string>()
  const inspect = (node: SyntaxNode): void => {
    if (node.type === 'CallExpression' && nameOf(node.callee) === ELEMENT && Array.isArray(node.arguments)) {
      const [type, attributes, ...children] = node.arguments.filter(isNode)
      const name = nameOf(type)
      if (type !== undefined && name !== undefined && name !== 'Fragment') components.set(type, name)
      const values = attributes?.type === 'ObjectExpression' && Array.isArray(attributes.properties)
        ? attributes.properties.filter(isNode).map(property => property.value).filter(isNode)
        : []
      for (const value of [...values, ...children]) if (!isSafe(value)) guarded.add(value)
    }
    childNodes(node).forEach(inspect)
  }
  const render = (node: SyntaxNode): string => {
    let text = ''
    let at = node.start
    for (const child of childNodes(node)) {
      // Shorthand properties list one range twice.
      if (child.start < at) continue
      text += code.slice(at, child.start) + render(child)
      at = child.end
    }
    text += code.slice(at, node.end)
    const component = components.get(node)
    if (component !== undefined) return `(typeof ${component}==='undefined'?'Unknown':${component})`
    return guarded.has(node) ? `$g(()=>(${text}))` : text
  }
  const program = parseScript(code)
  inspect(program)
  return code.slice(0, program.start) + render(program) + code.slice(program.end)
}

/**
 * Find the interface in a statement written like a JSX child: `{list.map(…)}`, `{shown && <Text />}`, or the same
 * without braces. JavaScript evaluates such a statement and drops its value.
 */
function childExpression(code: string): string | undefined {
  const only = (body: unknown): SyntaxNode | undefined => Array.isArray(body) && body.length === 1 && isNode(body[0]) ? body[0] : undefined
  const outer = only(parseScript(code).body)
  const statement = outer?.type === 'BlockStatement' ? only(outer.body) : outer
  if (statement?.type !== 'ExpressionStatement' || !isNode(statement.expression)) return undefined
  const { expression } = statement
  const isMap = expression.type === 'CallExpression' && isNode(expression.callee) && expression.callee.type === 'MemberExpression'
    && ['map', 'flatMap'].includes(nameOf(expression.callee.property) ?? '')
  const isChild = statement !== outer || isMap || expression.type === 'LogicalExpression' || expression.type === 'ConditionalExpression'
  return isChild ? `(${code.slice(expression.start, expression.end)})` : undefined
}

function compileCell(cell: Cell): CompiledCell {
  const source = cell.kind === 'jsx'
    ? `(${cell.code})`
    : cell.code.replace(/^export\s+(?:default\s+)?/, '')
  try {
    const { code } = transform(source, {
      transforms: ['jsx', 'typescript'], jsxPragma: ELEMENT, jsxFragmentPragma: 'Fragment',
      production: true, keepUnusedImports: true, disableESTransforms: true,
    })
    const child = cell.kind === 'js' ? childExpression(code) : undefined
    const root = cell.kind === 'jsx' || child !== undefined
    return { code: guard(child ?? code), root, names: root ? [] : declaredNames(parseScript(code)) }
  } catch (error) {
    /* v8 ignore next -- both parsers throw Error instances */
    return { code: '', root: false, names: [], problem: error instanceof Error ? error.message : String(error) }
  }
}

const CONTROL = /<([A-Z]\w*)\b([^<]*?)\b(?:value|checked)=\{([a-z_$][\w$]*)\}([^<]*?)onChange=\{(set[A-Z]\w*)\}/g
const setterOf = (name: string): string => `set${name.slice(0, 1).toUpperCase()}${name.slice(1)}`

/** State a control reads and sets although the program never declares it, with a start value taken from the control. */
function undeclaredState(source: string, declared: ReadonlySet<string>): string {
  const seeds = new Map<string, string>()
  for (const [tag, component, , name, , setter] of source.matchAll(CONTROL)) {
    if (name === undefined || setter !== setterOf(name) || seeds.has(name) || declared.has(name) || declared.has(setter)) continue
    if (new RegExp(`(?:const|let|var)\\s*\\[\\s*${name.replaceAll('$', '\\$')}\\b`).test(source)) continue
    if (new RegExp(`\\b${setter}\\s*=`).test(source)) continue
    const minimum = /\bmin=\{(-?[\d.]+)\}/.exec(tag)?.[1]
    seeds.set(name, component === 'Switch' ? 'false' : minimum ?? 'undefined')
  }
  return [...seeds].map(([name, seed]) => `const [${name},${setterOf(name)}]=$s(${JSON.stringify(name)},${seed});`).join('')
}

/** Compiles successive prefixes of one program, reusing the pieces that did not change. */
export class ProgramCompiler {
  private readonly cache = new Map<string, CompiledCell>()

  /**
   * Compile the text received so far. The blocks of an answer are one program, so a later block uses the names of the
   * earlier ones.
   * @param blocks - blocks in order; only the last one may be a prefix.
   * @param final - whether the last block is complete.
   * @returns the script; pieces with a syntax error, or that declare a name again, are left out and reported.
   */
  compile(blocks: readonly string[], final: boolean): CompiledProgram {
    const shared = new Map<string, string>()
    const counts: number[] = []
    const problems: string[][] = []
    const declared = new Set<string>()
    let script = ''
    let first = 0
    for (const [index, source] of blocks.entries()) {
      const block = this.block(source, final || index < blocks.length - 1, first, shared)
      script += `$block(${index});\n${block.script}`
      first += block.roots
      counts.push(block.roots)
      problems.push(block.problems)
      for (const name of block.names) declared.add(name)
    }
    return { script: undeclaredState(blocks.join('\n'), declared) + script, counts, problems }
  }

  /** Compile one block. `shared` holds the declarations of earlier blocks by name and receives those of this one. */
  private block(source: string, final: boolean, first: number, shared: Map<string, string>): {
    readonly script: string
    readonly roots: number
    readonly problems: string[]
    /** Names the block declares. */
    readonly names: Iterable<string>
  } {
    const problems: string[] = []
    const declared = new Map<string, string>()
    let script = ''
    let roots = 0
    let application: string | undefined
    for (const cell of splitProgram(source, final).cells) {
      if (/^import\b/.test(cell.code)) continue
      const exported = /^export\s+default\s+(?:function\s+([A-Z]\w*)|([A-Z]\w*)\s*;?$)/.exec(cell.code)
      if (exported !== null) application = exported[1] ?? exported[2]
      if (exported?.[2] !== undefined) continue
      const { code, root, names, problem } = this.cell(cell)
      // A block that repeats a declaration of an earlier one means the same value.
      if (names.length > 0 && names.every(name => shared.get(name) === code)) continue
      // JavaScript rejects a script that declares a name twice, which would remove the whole interface.
      const repeated = names.find(name => declared.has(name))
      if (problem !== undefined) problems.push(problem)
      else if (repeated !== undefined) problems.push(`'${repeated}' is declared twice`)
      else if (root) script += `$root(${first + roots++},()=>${code.trim().replace(/;$/, '')});\n`
      else script += `${code}\n`
      if (repeated === undefined) for (const name of names) declared.set(name, code)
    }
    if (application !== undefined && roots === 0) script += `$root(${first + roots++},()=>${ELEMENT}(${application},null));\n`
    // Unrelated interfaces in one answer can use one name for different values; the later block then keeps its names to itself.
    if ([...declared.keys()].some(name => shared.has(name))) script = `{\n${script}}\n`
    else for (const [name, code] of declared) shared.set(name, code)
    return { script, roots, problems, names: declared.keys() }
  }

  private cell(cell: Cell): CompiledCell {
    const key = `${cell.kind}${cell.code}`
    const known = this.cache.get(key)
    if (known !== undefined) return known
    const compiled = compileCell(cell)
    // A repaired root is one frame of a stream; the next frame replaces it.
    if (!cell.repaired) this.cache.set(key, compiled)
    return compiled
  }
}
