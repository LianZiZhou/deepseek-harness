/** Tool contribution changes and shared execution policy events. @module */
import type { Scoped } from '@deepseek-ai/dsh-scope'
import type {
  ToolExecution, ToolDispatchExecution, ToolExecutionResult, PreToolDecision, PostToolDecision,
  PostToolBatchContext, PostToolBatchDecision, ToolsPrefetchPayload, ToolsRefreshPayload,
} from './contracts.ts'
import type { ToolsService } from './index.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Allow, deny, cancel, or ask before dispatch. `next()` delegates to allow;
     * `cancel` selects the canonical pre-dispatch cancellation result, and missing
     * approval support turns `ask` into denial. Listeners returning `allow` or `ask`
     * may include `updatedInput`, which is schema-validated, reserved-key-checked,
     * and re-evaluated against approval and monotonic guards before dispatch. Async
     * gates must observe `exec.signal`; the registry rechecks cancellation after
     * they settle but never abandons their promise.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent's calls.
     * @param exec - the pending call (name, parsed arguments, caller agent).
     * @mode waterfall
     */
    'tools/pre-execute'(this: Scoped<ToolsService>, exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision>
    /**
     * Around-dispatch waterfall for timeout, retry, or metrics. `next()` returns
     * a normalized result; wrappers may change only `exec.signal`, while call
     * identity remains immutable. The registry re-fuses the original caller
     * signal before the body, so replacement cannot detach caller cancellation;
     * wrappers must still restore their signal and reach quiescence.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent's calls.
     * @param exec - the allowed call about to dispatch (name, parsed arguments, caller agent, signal).
     * @mode waterfall
     */
    'tools/execute'(this: Scoped<ToolsService>, exec: ToolDispatchExecution, next: () => Promise<ToolExecutionResult>): Promise<ToolExecutionResult>
    /**
     * Accept, replace, enrich, or block a normalized dispatch result. `next()`
     * accepts it unchanged; thrown tools still reach this waterfall as errors. Async
     * listeners must observe `exec.signal`; after they settle, caller
     * cancellation replaces only a successful accepted outcome with the code
     * selected by whether the tool body was invoked.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent's calls.
     * @param exec - the call that just ran (name, parsed arguments, caller agent).
     * @param result - the dispatch outcome a listener may accept, replace, or block.
     * @mode waterfall
     */
    'tools/post-execute'(this: Scoped<ToolsService>, exec: ToolExecution, result: Readonly<ToolExecutionResult>, next: () => Promise<PostToolDecision>): Promise<PostToolDecision>
    /**
     * Inspect an entire settled tool batch once before the next model request.
     * Listeners may attach context, stop turn continuation, or block with
     * corrective feedback for the next step. When a tool in the batch already
     * concluded the turn, observation still runs while `block` is discarded.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent's batches.
     * @param batch - the ordered settled entries, turn/step metadata, and signal.
     * @mode waterfall
     */
    'tools/post-batch'(this: Scoped<ToolsService>, batch: PostToolBatchContext, next: () => Promise<PostToolBatchDecision>): Promise<PostToolBatchDecision>
    /**
     * Announce queued follow-up calls in the current batch while an exclusive call
     * is executing, enabling read-only speculative pre-classification (e.g. auto-review).
     * Listeners must remain read-only, respect `payload.signal`, and never mutate session state.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent's batches.
     * @param payload - the upcoming calls, agent, and batch cancellation signal.
     * @mode emit
     */
    'tools/prefetch'(this: Scoped<ToolsService>, payload: ToolsPrefetchPayload): void
    /**
     * Refresh dynamic tool providers (such as MCP connections or late-loaded plugins)
     * after a tool batch completes and before the next step captures its declarations.
     * Listeners should respect `payload.signal` and avoid throwing fatal turn errors.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent's refreshes.
     * @param payload - the agent and cancellation signal for the refresh boundary.
     * @mode serial
     */
    'tools/refresh'(this: Scoped<ToolsService>, payload: ToolsRefreshPayload): Promise<void> | void
    /**
     * Observe the frozen, lossless-JSON final outcome. Listener failures are contained.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): keyed by `exec.agent`.
     * @param exec - the execution object that traversed the pipeline.
     * @param result - a deep-frozen snapshot of the final returned result.
     * @mode emit
     */
    'tools/result'(this: Scoped<ToolsService>, exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): undefined
    /**
     * A tool was registered or unregistered, a registry inclusion changed, a
     * scoped restriction changed, or a root registry was selected or unloaded.
     * Entries an included registry adds or removes later do not emit this
     * event. When `ctx.tools` emits it for a registration, inclusion,
     * restriction, or root selection, every listener runs; the listener
     * failures are rethrown together as an `AggregateError`, which fails that
     * contribution, undoes it, and emits this event again; a removal is not
     * undone. Another producer may handle a listener failure differently,
     * for example by logging it. Unfiltered
     * registry notification: scoped listeners receive changes from every scope
     * because a global contribution can affect every agent's next assembly.
     * @mode emit
     */
    'tools/change'(): void
  }
}
