/**
 * The part of the published `context-mode` package this plugin calls: its OpenCode 2 plugin entry. The package ships
 * no type declarations; {@link ./upstream.ts} validates every value it returns.
 */
declare module 'context-mode' {
  /** The OpenCode 2 plugin context fields `setup` reads. */
  export interface OpenCodeSetupContext {
    readonly location: { readonly directory: string }
    readonly tool: {
      transform(edit: (editor: { add(tool: unknown): void }) => void): Promise<void>
      hook(name: string, listener: (input: never) => Promise<void>): Promise<void>
    }
    readonly session: {
      hook(name: string, listener: (input: never) => Promise<void>): Promise<void>
    }
    readonly event: {
      subscribe(options: { readonly types: readonly string[]; readonly signal: AbortSignal }): AsyncIterable<unknown>
    }
  }

  /**
   * Register context-mode's tools and hooks on one OpenCode 2 plugin context.
   * @param ctx - plugin context for one project directory.
   * @returns the disposer that closes the instance's stores.
   */
  export function setup(ctx: OpenCodeSetupContext): Promise<() => void>
}
