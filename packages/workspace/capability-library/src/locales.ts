/**
 * Locale-owned text of the project MCP trust prompt; the audit reason stays English.
 * @module @deepseek-ai/dsh-capability-library/src/locales
 */

type TrustText = (name: string, path: string, runs: string) => string

/** English trust prompt. */
export const en: { trust: TrustText } = {
  trust: (name, path, runs) => `Trust MCP server "${name}" from ${path}? It runs: ${runs}. Allowing trusts this definition in this project until the file changes it.`,
}

/** Chinese trust prompt. */
export const zh = {
  trust: (name, path, runs) => `是否信任 ${path} 中的 MCP 服务器「${name}」？它将运行：${runs}。允许后，在文件更改该定义之前，此项目都信任它。`,
} satisfies typeof en

/** Japanese trust prompt. */
export const ja = {
  trust: (name, path, runs) => `${path} の MCP サーバー「${name}」を信頼しますか？実行内容：${runs}。許可すると、ファイルでこの定義が変わるまでこのプロジェクトで信頼します。`,
} satisfies typeof en

/** Spanish trust prompt. */
export const es = {
  trust: (name, path, runs) => `¿Confiar en el servidor MCP "${name}" de ${path}? Ejecuta: ${runs}. Al permitirlo, se confía en esta definición en este proyecto hasta que el archivo la cambie.`,
} satisfies typeof en

/** French trust prompt. */
export const fr = {
  trust: (name, path, runs) => `Faire confiance au serveur MCP « ${name} » de ${path} ? Il exécute : ${runs}. Autoriser approuve cette définition dans ce projet jusqu'à ce que le fichier la modifie.`,
} satisfies typeof en

/** German trust prompt. */
export const de = {
  trust: (name, path, runs) => `Dem MCP-Server „${name}“ aus ${path} vertrauen? Er führt aus: ${runs}. Zulassen vertraut dieser Definition in diesem Projekt, bis die Datei sie ändert.`,
} satisfies typeof en

/** Russian trust prompt. */
export const ru = {
  trust: (name, path, runs) => `Доверять MCP-серверу «${name}» из ${path}? Он запускает: ${runs}. Разрешение доверяет этому определению в проекте, пока файл его не изменит.`,
} satisfies typeof en

/** Portuguese trust prompt. */
export const pt = {
  trust: (name, path, runs) => `Confiar no servidor MCP "${name}" de ${path}? Ele executa: ${runs}. Permitir confia nesta definição neste projeto até que o arquivo a altere.`,
} satisfies typeof en

/**
 * Translations of the trust prompt for the Client's localized-text resolver.
 * @param name - the server name.
 * @param path - the project MCP file.
 * @param runs - the command line or endpoint the server runs.
 * @returns localized prompt text.
 */
export function trustDisplayReason(name: string, path: string, runs: string): Record<'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de' | 'ru' | 'pt', string> {
  const text = (locale: typeof en): string => locale.trust(name, path, runs)
  return { en: text(en), zh: text(zh), ja: text(ja), es: text(es), fr: text(fr), de: text(de), ru: text(ru), pt: text(pt) }
}
