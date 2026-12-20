/**
 * V8 compile cache for installed `dsh` processes.
 * @module @deepseek-ai/dsh/compile-cache
 */

import { enableCompileCache, flushCompileCache } from 'node:module'
import { dshCachePath } from '@deepseek-ai/dsh-home-paths'

/**
 * Reuse compiled module code across launches. Modules loaded after this call read from and record into
 * `$DSH_HOME/cache/compile-cache`; Node validates each record against the module's content, so a changed module is
 * compiled again. Node's own `NODE_COMPILE_CACHE` and `NODE_DISABLE_COMPILE_CACHE` settings take precedence, and a
 * directory Node cannot use leaves the launch uncached.
 */
export function enableLaunchCompileCache(): void {
  enableCompileCache(dshCachePath('compile-cache'))
}

/**
 * Write the code compiled so far. Node otherwise writes it only at a normal exit, which a terminated long-running
 * process never reaches. Without an enabled cache this does nothing.
 */
export function persistLaunchCompileCache(): void {
  flushCompileCache()
}
