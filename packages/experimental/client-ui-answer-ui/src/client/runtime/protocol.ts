/** Messages between the page and the Worker that runs `ui` programs, and the interface tree they carry. */

/** Reference to an event handler that stays in the sandbox. */
export interface HandlerReference {
  readonly $f: string
}

/** One element: component name, key, attributes, and children. */
export interface UiElement {
  readonly t: string
  readonly k?: string | number
  readonly p: Readonly<Record<string, unknown>>
  readonly c: readonly UiNode[]
}

/** Anything a program can render. */
export type UiNode = null | string | UiElement | readonly UiNode[]

/** A message a button handler asked to put in the composer. */
export interface OutgoingText {
  readonly text: string
  readonly data?: unknown
}

/** One of the user's sessions, as a program sees it. */
export interface HarnessSession {
  readonly id: string
  readonly title: string
  /** Name of the session's directory, or an empty string. */
  readonly workspace: string
  readonly running: boolean
  /** Unix milliseconds. */
  readonly updatedAt: number
}

/** One listed plugin, as a program sees it. */
export interface HarnessPlugin {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly version: string
  readonly installed: boolean
  readonly enabled: boolean
  readonly official: boolean
}

/** The user's own lists. A program receives only those it asks for, and only while the user allows access. */
export interface HarnessLists {
  readonly sessions: readonly HarnessSession[]
  readonly plugins: readonly HarnessPlugin[]
}

/** What a handler asked the page to do. */
export interface UiRequests {
  /** Text handed over by `send()` during the event that produced this frame. */
  readonly send: readonly OutgoingText[]
  /** Session id given to `openSession()` during that event. */
  readonly open: string | null
}

/** Syntax and run-time problems of one block. */
export type BlockProblems = readonly string[]

/** One rendered state of a program. */
export interface UiFrame extends UiRequests {
  readonly roots: readonly UiNode[]
  /** Number of roots in each block of the program; the blocks' roots follow each other. */
  readonly counts: readonly number[]
  /** Lists the program has read. */
  readonly asks: readonly (keyof HarnessLists)[]
  /** Problems of each block. */
  readonly problems: readonly BlockProblems[]
}

/** Page to Worker. */
export type WorkerRequest =
  | { readonly kind: 'source'; readonly id: number; readonly program: number; readonly blocks: readonly string[]; readonly final: boolean }
  | { readonly kind: 'event'; readonly id: number; readonly program: number; readonly handler: string; readonly value: unknown }
  | { readonly kind: 'lists'; readonly id: number; readonly program: number; readonly lists: Partial<HarnessLists> }
  | { readonly kind: 'close'; readonly id: number; readonly program: number }

/** Worker to page; every request gets one reply. */
export interface WorkerReply {
  readonly id: number
  readonly frame?: UiFrame
  readonly error?: string
}
