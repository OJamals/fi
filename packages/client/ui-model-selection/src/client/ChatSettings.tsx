/** Session-local controls in the composer model menu. */
import { useId, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChatOptions } from '@deepseek-ai/dsh-api-remotes/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ModelSelectInjected } from './slots.ts'
import css from './ModelSelect.module.css'

/**
 * Edit a draft until Save commits all fields together.
 * @param props - projected settings, command, close callback and localized copy.
 * @returns the chat settings dialog.
 */
export function ChatSettings({ options, save, close, t }: PropsLocale<'model'> & {
  options: ChatOptions
  save: NonNullable<ModelSelectInjected['setChatOptions']>
  close: () => void
}) {
  const id = useId()
  const [instructions, setInstructions] = useState(options.instructions ?? '')
  const [temperature, setTemperature] = useState(String(options.temperature ?? ''))
  const [limit, setLimit] = useState(String(options.maxTokens ?? ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const submit = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await save({
        ...instructions.trim() ? { instructions: instructions.trim() } : {},
        ...temperature ? { temperature: Number(temperature) } : {},
        ...limit ? { maxTokens: Number(limit) } : {},
      })
      if (result.ok) close()
      else setError(result.error.code === 'session/writer-held' ? t('error.sessionInUse') : result.error.message)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally { setBusy(false) }
  }
  return (
    <Modal open title={t('chat.title')} description={t('chat.description')} closeLabel={t('chat.close')}
      onClose={() => { if (!busy) close() }}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={() => {
          setInstructions(''); setTemperature(''); setLimit(''); setError(undefined)
        }}>{t('chat.reset')}</Button>
        <Button variant="outline" disabled={busy} onClick={close}>{t('chat.cancel')}</Button>
        <Button type="submit" form={id} variant="primary" disabled={busy}>{t('chat.save')}</Button>
      </>}>
      <form id={id} className={css.settings} onSubmit={(event) => { event.preventDefault(); if (!busy) void submit() }}>
        <label>{t('chat.instructions')}
          <textarea data-modal-autofocus="" rows={5} maxLength={16384} placeholder={t('chat.example')}
            disabled={busy} value={instructions} onChange={(event) => { setInstructions(event.target.value) }} />
        </label>
        <div className={css.controls}>
          <label>{t('chat.temperature')}
            <input type="number" min={0} max={2} step="any" placeholder={t('effort.providerDefault')}
              disabled={busy} value={temperature} onChange={(event) => { setTemperature(event.target.value) }} />
          </label>
          <label>{t('chat.output')}
            <input type="number" min={1} max={2147483647} step={1} placeholder={t('effort.providerDefault')}
              disabled={busy} value={limit} onChange={(event) => { setLimit(event.target.value) }} />
          </label>
        </div>
        <p>{t('chat.hint')}</p>
        {error !== undefined && <p role="alert">{error}</p>}
      </form>
    </Modal>
  )
}
