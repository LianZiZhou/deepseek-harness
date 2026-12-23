import { SHIPPED_LOCALE_IDS } from '../../../scripts/shipped-locales.ts'
import { describe, expect, it } from 'vitest'
import {
  de, desktopRestartConfirmation, desktopUpdateReadyConfirmation, en, es, formatDesktopMessage, fr, ja, pt,
  resolveDesktopLocale, resolveDesktopStartupLocale, ru, zh,
} from '../src/locale.ts'

describe('desktop locale dictionaries', () => {
  it('uses the same concise Chinese configuration error in the toast and details', () => {
    for (const message of [zh.updateConfigurationRead, zh.updateConfigurationFormat, zh.updateConfigurationChannel]) {
      expect(message).toBe('配置文件异常，更新已暂停')
    }
  })

  it('ships baseline and Japanese keys and falls back for unsupported languages', () => {
    expect(Object.keys(zh)).toEqual(Object.keys(en))
    expect(Object.keys(ja)).toEqual(Object.keys(en))
    expect(resolveDesktopLocale('JA-jp')).toEqual({ id: 'ja', messages: ja })
    expect(resolveDesktopLocale('zh-Hans-CN').messages).toEqual(zh)
    expect(resolveDesktopLocale('en-US').messages).toEqual(en)
    expect(resolveDesktopLocale('it-IT').messages).toEqual(en)
  })

  it.each([
    ['es', 'es-MX', es], ['fr', 'fr-CA', fr], ['de', 'de-DE', de],
    ['ru', 'ru-RU', ru], ['pt', 'pt-BR', pt],
  ] as const)('resolves %s, preserves placeholders, and honors saved preferences', (id, tag, messages) => {
    expect(resolveDesktopLocale(tag.toUpperCase())).toEqual({ id, messages })
    expect(resolveDesktopStartupLocale(id, ['zh-CN']).id).toBe(id)
    expect(resolveDesktopStartupLocale(null, ['it-IT', tag, 'en-US']).id).toBe(id)
    expect(Object.keys(messages)).toEqual(Object.keys(en))
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      const placeholders = (text: string): string[] => (text.match(/\{\w+\}/gu) ?? []).sort()
      expect(placeholders(messages[key]), key).toEqual(placeholders(en[key]))
    }
  })

  it.each(SHIPPED_LOCALE_IDS)('resolves every shipped language %s without fallback', (id) => {
    expect(resolveDesktopLocale(id).id).toBe(id === 'zh' ? 'zh-CN' : id)
    expect(resolveDesktopStartupLocale(null, [id]).id).toBe(id === 'zh' ? 'zh-CN' : id)
  })

  it('formats named values without consuming unknown placeholders', () => {
    expect(formatDesktopMessage('{name}@{version} {missing}', { name: 'plugin', version: '1.2.3' }))
      .toBe('plugin@1.2.3 {missing}')
  })

  it('prefers an explicit supported choice, then the first supported system language', () => {
    expect(resolveDesktopStartupLocale('zh', ['en-US']).id).toBe('zh-CN')
    expect(resolveDesktopStartupLocale('EN', ['zh-CN']).id).toBe('en')
    expect(resolveDesktopStartupLocale(null, ['ja-JP', 'zh-Hant', 'en-US']).id).toBe('ja')
    expect(resolveDesktopStartupLocale(null, ['en-US', 'zh-CN']).id).toBe('en')
    expect(resolveDesktopStartupLocale(null, ['ja-JP']).id).toBe('ja')
    expect(resolveDesktopStartupLocale(null, []).id).toBe('en')
    expect(resolveDesktopStartupLocale('ja', ['zh-CN']).id).toBe('ja')
  })

})

describe('desktop update confirmation', () => {
  const version = '1.2.3-beta.4'

  it('asks whether to reload the workspace now without restarting the app', () => {
    expect(desktopUpdateReadyConfirmation(zh, version, 'win32', 'runtime')).toEqual({
      message: '新版本 1.2.3-beta.4 已准备就绪',
      detail: '是否立即应用更新？更新会重新加载工作区，无需重启应用。',
    })
  })

  it.each([
    ['en', 'Update now', 'Update later', 'unsaved'],
    ['zh', '立即更新', '稍后更新', '未保存'],
    ['ja', '今すぐアップデート', '後でアップデート', '未保存'],
    ['es', 'Actualizar ahora', 'Actualizar más tarde', 'sin guardar'],
    ['fr', 'Mettre à jour maintenant', 'Mettre à jour plus tard', 'non enregistrées'],
    ['de', 'Jetzt aktualisieren', 'Später aktualisieren', 'nicht gespeicherte'],
    ['ru', 'Обновить сейчас', 'Обновить позже', 'несохранённые'],
    ['pt', 'Atualizar agora', 'Atualizar mais tarde', 'não salvas'],
  ])('offers both choices in %s and warns about unsaved work only when active', (id, now, later, risk) => {
    const { messages } = resolveDesktopLocale(id)
    const idle = desktopUpdateReadyConfirmation(messages, version, 'darwin', 'runtime')
    const active = desktopUpdateReadyConfirmation(messages, version, 'darwin', 'runtime', true)
    expect(messages.applyRuntimeUpdate).toBe(now)
    expect(messages.updateLater).toBe(later)
    expect(active.message).toContain(version)
    expect(active.detail).toContain(idle.detail)
    expect(active.detail.toLowerCase()).toContain(risk)
    expect(idle.detail.toLowerCase()).not.toContain(risk)
  })

  it('warns that running agents, tasks and terminals may be interrupted', () => {
    const ready = desktopUpdateReadyConfirmation(zh, version, 'win32', 'runtime', true)
    expect(ready.detail).toContain('正在运行的 Agent、任务和终端可能会中断，未保存的状态可能会丢失。')
  })

  it.each(['win32', 'darwin'])('keeps installer guidance on %s even with active work', (platform) => {
    const expected = {
      message: 'Version 1.2.3-beta.4 is ready to install',
      detail: platform === 'win32' ? en.updateDownloadedDetailWindows : en.updateDownloadedDetail,
    }
    expect(desktopUpdateReadyConfirmation(en, version, platform)).toEqual(expected)
    expect(desktopUpdateReadyConfirmation(en, version, platform, 'installer', true)).toEqual(expected)
  })
})

describe('desktop restart confirmation', () => {
  const version = '1.2.3-beta.4'

  it.each([
    ['runtime', '立即重启会应用热更新 1.2.3-beta.4 并重新加载工作区，以下任务将会中断：'],
    ['installer', '立即重启会安装核心更新 1.2.3-beta.4 并重启应用，以下任务将会中断：'],
  ] as const)('names the %s update, lists running work, and explains waiting for idle', (mode, effect) => {
    expect(desktopRestartConfirmation(zh, { mode, version }, { agents: 2, tasks: 1, terminals: true }, true)).toEqual({
      message: '仍有任务正在运行',
      detail: `${effect}\n• Agent：2 个\n• 后台任务：1 个\n• 终端中的命令\n\n选择“空闲后重启”，将在符合设置中的空闲条件时执行。`,
    })
  })

  it('lists only the work that is running and omits waiting when nothing is updated', () => {
    expect(desktopRestartConfirmation(en, { mode: 'host' }, { agents: 0, tasks: 3, terminals: false }, false)).toEqual({
      message: 'Work is still running',
      detail: 'Restarting now reloads the workspace. It interrupts:\n• Background tasks: 3',
    })
  })

  it.each(SHIPPED_LOCALE_IDS)('never names the process or shell in %s update copy', (id) => {
    const { messages } = resolveDesktopLocale(id)
    const copy = [messages.updateRuntimeVersion, messages.updateCoreVersion, messages.updateChoose, messages.updateChooseDetail,
      messages.restartRuntimeDetail, messages.restartCoreDetail, messages.restartHostDetail, messages.restartWhenIdleDetail,
      messages.restartFailed].join('\n')
    expect(copy).not.toMatch(/\b(?:shell|host)\b|壳|シェル/iu)
  })
})
