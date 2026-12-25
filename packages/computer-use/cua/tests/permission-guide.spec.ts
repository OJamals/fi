/** Native permission-guide parameters follow the Client language and the requested privilege. */
import { expect, it } from 'vitest'
import { createPermissionParameters, PermissionGuideParameters, PermissionSettingsParameters } from '../src/macos/permission-guide.ts'

const parameters = createPermissionParameters(250)

it.each([
  ['en', 'Back', 'Accessibility'],
  ['zh-CN', '返回', '辅助功能'],
  ['ja-JP', '戻る', 'アクセシビリティ'],
  ['ES', 'Volver', 'Accesibilidad'],
  ['fr-CA', 'Retour', 'Accessibilité'],
  ['de', 'Zurück', 'Barrierefreiheit'],
  ['ru', 'Назад', 'Доступность'],
  ['pt-BR', 'Voltar', 'Acessibilidade'],
  ['ko-KR', 'Back', 'Accessibility'],
])('builds a complete guide request for locale %s', (locale, backLabel, permissionName) => {
  const result = PermissionGuideParameters.parse(parameters('requestPermission', 'accessibility', locale))
  expect(result).toMatchObject({ backLabel, pollIntervalMs: 250 })
  expect(result.instruction).toContain(permissionName)
  expect(result.instruction).toContain('{application}')
  expect(result.instruction).not.toContain('{permission}')
  expect(result.settingsMessage).toContain(permissionName)
})

it('sends only the privacy pane message when opening System Settings', () => {
  const result = parameters('openPermissionSettings', 'screenRecording', 'en-GB')
  expect(result).toEqual({
    permission: 'screenRecording', settingsMessage: 'Open System Settings > Privacy & Security > Screen Recording manually.',
  })
  expect(PermissionSettingsParameters.safeParse(result).success).toBe(true)
})
