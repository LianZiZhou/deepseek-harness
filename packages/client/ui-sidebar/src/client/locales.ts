/** `sidebar` namespace dictionaries for shell controls and global panels. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'panels.unpinTooltip': '从左侧栏取消固定',
  'panels.unpin': '从侧边栏取消固定{name}',
  'session.new': '新会话',
  'session.new.label': '新建会话',
  'toggle.open': '打开侧边栏',
  'toggle.collapse': '收起侧边栏',
  'panels.label': '全局面板',
  'navigation.label': '导航',
  'panels.more': '更多',
  'version.copied': '版本号复制成功',
  'entries.title': '侧边栏入口',
  'entries.hint': '拖动可调整顺序。关闭的入口会收进“更多”菜单；“更多”也关闭时，只能在这里重新打开。',
  'entries.reset': '恢复默认',
  'entries.reorder': '调整{name}的顺序，第 {position} 项，共 {total} 项',
  'entries.reorderHint': '拖动或按上下方向键调整顺序',
  'entries.show': '在侧边栏显示{name}',
  'entries.failed': '未能保存，请重试',
} satisfies Record<string, string>

/** The sidebar namespace key union. */
export type SidebarKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'panels.unpinTooltip': 'Unpin from left sidebar',
  'panels.unpin': 'Unpin {name} from sidebar',
  'session.new': 'New Session',
  'session.new.label': 'New session',
  'toggle.open': 'Open sidebar',
  'toggle.collapse': 'Collapse sidebar',
  'panels.label': 'Global panels',
  'navigation.label': 'Navigation',
  'panels.more': 'More',
  'version.copied': 'Version copied',
  'entries.title': 'Sidebar entries',
  'entries.hint': 'Drag to reorder. Entries you turn off move to the More menu. With More off too, turn them back on here.',
  'entries.reset': 'Reset to default',
  'entries.reorder': 'Reorder {name}, {position} of {total}',
  'entries.reorderHint': 'Drag or use the up and down arrow keys to reorder',
  'entries.show': 'Show {name} in the sidebar',
  'entries.failed': 'Could not save the change. Try again.',
} satisfies Record<SidebarKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'panels.unpinTooltip': '左サイドバーから固定解除',
  'panels.unpin': '{name}をサイドバーから固定解除',
  'session.new': '新規セッション',
  'session.new.label': '新規セッション',
  'toggle.open': 'サイドバーを開く',
  'toggle.collapse': 'サイドバーを折りたたむ',
  'panels.label': 'グローバルパネル',
  'navigation.label': 'ナビゲーション',
  'panels.more': 'その他',
  'version.copied': 'バージョンをコピーしました',
  'entries.title': 'サイドバーの項目',
  'entries.hint': 'ドラッグして並べ替えます。オフにした項目は「その他」メニューに移動します。「その他」もオフの場合は、ここで再度オンにできます。',
  'entries.reset': 'デフォルトに戻す',
  'entries.reorder': '{name}を並べ替え（{total}件中{position}番目）',
  'entries.reorderHint': 'ドラッグまたは上下の矢印キーで並べ替え',
  'entries.show': '{name}をサイドバーに表示',
  'entries.failed': '保存できませんでした。もう一度お試しください。',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  'panels.unpinTooltip': 'Desanclar de la barra lateral izquierda',
  'panels.unpin': 'Desfijar {name} de la barra lateral',
  'session.new': 'Nueva sesión',
  'session.new.label': 'Nueva sesión',
  'toggle.open': 'Abrir barra lateral',
  'toggle.collapse': 'Contraer barra lateral',
  'panels.label': 'Paneles globales',
  'navigation.label': 'Navegación',
  'panels.more': 'Más',
  'version.copied': 'Versión copiada',
  'entries.title': 'Entradas de la barra lateral',
  'entries.hint': 'Arrastra para reordenar. Las entradas desactivadas pasan al menú Más. Si Más también está desactivado, vuelve a activarlas aquí.',
  'entries.reset': 'Restablecer',
  'entries.reorder': 'Reordenar {name}, {position} de {total}',
  'entries.reorderHint': 'Arrastra o usa las flechas arriba y abajo para reordenar',
  'entries.show': 'Mostrar {name} en la barra lateral',
  'entries.failed': 'No se pudo guardar el cambio. Inténtalo de nuevo.',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  'panels.unpinTooltip': "Retirer l'épingle de la barre latérale gauche",
  'panels.unpin': 'Désépingler {name} de la barre latérale',
  'session.new': 'Nouvelle séance',
  'session.new.label': 'Nouvelle séance',
  'toggle.open': 'Ouvrir la barre latérale',
  'toggle.collapse': 'Réduire la barre latérale',
  'panels.label': 'Panneaux globaux',
  'navigation.label': 'Navigation',
  'panels.more': 'Plus',
  'version.copied': 'Version copiée',
  'entries.title': 'Entrées de la barre latérale',
  'entries.hint': 'Faites glisser pour réorganiser. Les entrées désactivées passent dans le menu Plus. Si Plus est aussi désactivé, réactivez-les ici.',
  'entries.reset': 'Réinitialiser',
  'entries.reorder': 'Réorganiser {name}, {position} sur {total}',
  'entries.reorderHint': 'Faites glisser ou utilisez les flèches haut et bas pour réorganiser',
  'entries.show': 'Afficher {name} dans la barre latérale',
  'entries.failed': "Impossible d'enregistrer la modification. Réessayez.",
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  'panels.unpinTooltip': 'Von der linken Seitenleiste lösen',
  'panels.unpin': '{name} von der Seitenleiste lösen',
  'session.new': 'Neue Sitzung',
  'session.new.label': 'Neue Sitzung',
  'toggle.open': 'Seitenleiste öffnen',
  'toggle.collapse': 'Seitenleiste einklappen',
  'panels.label': 'Globale Bereiche',
  'navigation.label': 'Navigation',
  'panels.more': 'Mehr',
  'version.copied': 'Version kopiert',
  'entries.title': 'Einträge der Seitenleiste',
  'entries.hint': 'Zum Sortieren ziehen. Ausgeschaltete Einträge stehen im Menü „Mehr“. Ist auch „Mehr“ ausgeschaltet, lassen sie sich hier wieder einschalten.',
  'entries.reset': 'Zurücksetzen',
  'entries.reorder': '{name} verschieben, {position} von {total}',
  'entries.reorderHint': 'Zum Sortieren ziehen oder die Pfeiltasten nach oben und unten verwenden',
  'entries.show': '{name} in der Seitenleiste anzeigen',
  'entries.failed': 'Die Änderung konnte nicht gespeichert werden. Versuchen Sie es erneut.',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  'panels.unpinTooltip': 'Открепить от левой боковой панели',
  'panels.unpin': 'Открепить {name} от боковой панели',
  'session.new': 'Новая сессия',
  'session.new.label': 'Новая сессия',
  'toggle.open': 'Открыть боковую панель',
  'toggle.collapse': 'Свернуть боковую панель',
  'panels.label': 'Глобальные панели',
  'navigation.label': 'Навигация',
  'panels.more': 'Ещё',
  'version.copied': 'Версия скопирована',
  'entries.title': 'Пункты боковой панели',
  'entries.hint': 'Перетащите, чтобы изменить порядок. Выключенные пункты переходят в меню «Ещё». Если «Ещё» тоже выключено, включить их можно здесь.',
  'entries.reset': 'Сбросить',
  'entries.reorder': 'Переместить {name}, {position} из {total}',
  'entries.reorderHint': 'Перетащите или используйте стрелки вверх и вниз, чтобы изменить порядок',
  'entries.show': 'Показывать {name} на боковой панели',
  'entries.failed': 'Не удалось сохранить изменение. Повторите попытку.',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  'panels.unpinTooltip': 'Soltar da barra lateral esquerda',
  'panels.unpin': 'Desafixar {name} da barra lateral',
  'session.new': 'Nova sessão',
  'session.new.label': 'Nova sessão',
  'toggle.open': 'Abrir barra lateral',
  'toggle.collapse': 'Recolher barra lateral',
  'panels.label': 'Painéis globais',
  'navigation.label': 'Navegação',
  'panels.more': 'Mais',
  'version.copied': 'Versão copiada',
  'entries.title': 'Entradas da barra lateral',
  'entries.hint': 'Arraste para reordenar. As entradas desativadas vão para o menu Mais. Se Mais também estiver desativado, reative-as aqui.',
  'entries.reset': 'Restaurar padrão',
  'entries.reorder': 'Reordenar {name}, {position} de {total}',
  'entries.reorderHint': 'Arraste ou use as setas para cima e para baixo para reordenar',
  'entries.show': 'Mostrar {name} na barra lateral',
  'entries.failed': 'Não foi possível salvar a alteração. Tente novamente.',
} satisfies Record<keyof typeof en, string>
