/** Markdown implementation labels and primitive chrome. */
export const zh = {
  'viewer.label': 'Markdown',
  'summary.title': '上下文摘要',
  'summary.expired': '重新加载页面后不保留摘要，请从对话中重新打开',
  'code.copy': '复制',
  'code.copied': '已复制',
  'footnotes': '脚注',
} satisfies Record<string, string>

/** Markdown namespace keys. */
export type MarkdownPreviewKey = keyof typeof zh

/** English labels, paired with the Chinese key set. */
export const en = {
  'viewer.label': 'Markdown',
  'summary.title': 'Context summary',
  'summary.expired': 'The summary is not kept after a page reload. Open it again from the conversation.',
  'code.copy': 'Copy',
  'code.copied': 'Copied',
  'footnotes': 'Footnotes',
} satisfies Record<MarkdownPreviewKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Markdown document renderer and its code/footnote controls. */
    documentMarkdown: MarkdownPreviewKey
  }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'viewer.label': 'Markdown',
  'summary.title': 'コンテキストの要約',
  'summary.expired': 'ページを再読み込みすると要約は保持されません。会話からもう一度開いてください。',
  'code.copy': 'コピー',
  'code.copied': 'コピーしました',
  'footnotes': '脚注',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  'viewer.label': 'Markdown',
  'summary.title': 'Resumen del contexto',
  'summary.expired': 'El resumen no se conserva al recargar la página. Vuelva a abrirlo desde la conversación.',
  'code.copy': 'Copiar',
  'code.copied': 'Copiado',
  'footnotes': 'Notas a pie de página',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  'viewer.label': 'Markdown',
  'summary.title': 'Résumé du contexte',
  'summary.expired': 'Le résumé n’est pas conservé après le rechargement de la page. Rouvrez-le depuis la conversation.',
  'code.copy': 'Copier',
  'code.copied': 'Copié',
  'footnotes': 'Notes de bas de page',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  'viewer.label': 'Markdown',
  'summary.title': 'Kontextzusammenfassung',
  'summary.expired': 'Nach dem Neuladen der Seite bleibt die Zusammenfassung nicht erhalten. Öffnen Sie sie im Gespräch erneut.',
  'code.copy': 'Kopieren',
  'code.copied': 'Kopiert',
  'footnotes': 'Fußnoten',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  'viewer.label': 'Markdown',
  'summary.title': 'Сводка контекста',
  'summary.expired': 'После перезагрузки страницы сводка не сохраняется. Откройте ее снова из диалога.',
  'code.copy': 'Копировать',
  'code.copied': 'Скопировано',
  'footnotes': 'Сноски',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  'viewer.label': 'Markdown',
  'summary.title': 'Resumo do contexto',
  'summary.expired': 'O resumo não é mantido após recarregar a página. Abra-o novamente pela conversa.',
  'code.copy': 'Copiar',
  'code.copied': 'Copiado',
  'footnotes': 'Notas de rodapé',
} satisfies Record<keyof typeof en, string>
