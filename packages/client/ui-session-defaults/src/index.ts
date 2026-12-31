/**
 * 新会话默认值的 Host 端。空的 apply 只让插件出现在 cordis.yml 里；各个页面由浏览器端提供，
 * 各层的值由 `@deepseek-ai/dsh-session-defaults` 保存和应用。
 */

/** Host 端没有行为。 */
export function apply(): void {}
