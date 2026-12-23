/**
 * Compaction surfaces of the Web client, node half. The empty apply exists so
 * the plugin appears in the host cordis.yml / Loader; the browser half owns
 * every surface through exports["./client"]. The `compaction-control` settings
 * namespace and the progress stream belong to
 * `@deepseek-ai/dsh-compaction-control`.
 */

/** Host plugin body — no host-side behavior for this surface plugin. */
export function apply(): void {}
