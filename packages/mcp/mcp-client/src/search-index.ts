/**
 * BM25 ranking of deferred MCP tools by their name, server, description, and parameter names and descriptions.
 *
 * @module
 */

/** BM25 term-frequency saturation. */
const K1 = 1.2
/** BM25 document-length normalization. */
const B = 0.75
/** Times a tool's raw name counts toward its document, so a name match outranks a description match. */
const NAME_WEIGHT = 3

/** One searchable tool. */
export interface SearchDocument {
  /** Identity returned by {@link SearchIndex.search}. */
  readonly id: string
  /** The server's configured name. */
  readonly server: string
  /** The server's own tool name. */
  readonly rawName: string
  /** The tool description. */
  readonly description: string
  /** The tool's JSON input schema. */
  readonly parameters: Record<string, unknown>
}

/** One ranked match. */
export interface SearchHit {
  /** The matching document's id. */
  readonly id: string
  /** Positive BM25 score; higher ranks first. */
  readonly score: number
}

/**
 * Split text into lowercase terms at non-alphanumeric characters and camel-case boundaries.
 * @param text - name, description, or query text.
 * @returns the terms in order, with repeats.
 */
export function searchTerms(text: string): string[] {
  return text
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(term => term.length > 0)
}

function parameterText(parameters: Record<string, unknown>): string {
  const properties = parameters['properties']
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) return ''
  const parts: string[] = []
  for (const [name, schema] of Object.entries(properties)) {
    parts.push(name)
    const description: unknown = typeof schema === 'object' && schema !== null ? Reflect.get(schema, 'description') : undefined
    if (typeof description === 'string') parts.push(description)
  }
  return parts.join(' ')
}

/** Immutable BM25 index over one set of documents. */
export class SearchIndex {
  private readonly terms: ReadonlyMap<string, ReadonlyMap<string, number>>
  private readonly lengths: ReadonlyMap<string, number>
  private readonly documentFrequency = new Map<string, number>()
  private readonly averageLength: number

  /** @param documents - the tools to rank; ids must be distinct. */
  constructor(documents: readonly SearchDocument[]) {
    const terms = new Map<string, Map<string, number>>()
    const lengths = new Map<string, number>()
    let total = 0
    for (const document of documents) {
      const name = searchTerms(document.rawName)
      const words = [
        ...Array.from({ length: NAME_WEIGHT }, () => name).flat(),
        ...searchTerms(document.server),
        ...searchTerms(document.description),
        ...searchTerms(parameterText(document.parameters)),
      ]
      const counts = new Map<string, number>()
      for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
      for (const word of counts.keys()) this.documentFrequency.set(word, (this.documentFrequency.get(word) ?? 0) + 1)
      terms.set(document.id, counts)
      lengths.set(document.id, words.length)
      total += words.length
    }
    this.terms = terms
    this.lengths = lengths
    this.averageLength = documents.length === 0 ? 0 : total / documents.length
  }

  /**
   * Rank the documents that share at least one term with the query.
   * @param query - free-text query.
   * @param include - optional filter over document ids.
   * @returns matches by descending score, ties by ascending id.
   */
  search(query: string, include: (id: string) => boolean = () => true): SearchHit[] {
    const words = [...new Set(searchTerms(query))]
    const count = this.terms.size
    const hits: SearchHit[] = []
    for (const [id, counts] of this.terms) {
      if (!include(id)) continue
      // oxlint-disable-next-line typescript/no-non-null-assertion -- lengths and terms share their keys
      const length = this.lengths.get(id)!
      let score = 0
      for (const word of words) {
        const frequency = counts.get(word)
        if (frequency === undefined) continue
        // oxlint-disable-next-line typescript/no-non-null-assertion -- every indexed term has a document frequency
        const documents = this.documentFrequency.get(word)!
        const idf = Math.log(1 + (count - documents + 0.5) / (documents + 0.5))
        score += idf * (frequency * (K1 + 1)) / (frequency + K1 * (1 - B + B * length / this.averageLength))
      }
      if (score > 0) hits.push({ id, score })
    }
    return hits.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }
}
