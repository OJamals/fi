/** Per-chat preferences opened from a sidebar row. */
import { useEffect, useId, useState } from 'react'
import { Button, IconSlidersTwoOutlineRegular, MenuItemButton, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChatOptions } from '@deepseek-ai/dsh-api-remotes/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionMenuItemProps } from '../contract/slots.ts'
import css from './ChatSettings.module.css'

/** The selected row stays independent of the active composer. */
export interface ChatSettingsInjected {
  hooks: { settingsTarget: HostObservable<SessionId | null> }
  dismiss: () => void
  load: (sessionId: SessionId, signal: AbortSignal) => Promise<ChatOptions>
  save: (sessionId: SessionId, options: ChatOptions) => Promise<RemoteResult<void>>
}

/**
 * Open settings for this row without switching chats.
 * @param props - Row identity, menu state and settings action.
 * @returns The chat settings item.
 */
export function ChatSettingsMenuItem({
  sessionId, useMenuOpenState, requestSettings, t,
}: SessionMenuItemProps<{ requestSettings: (id: SessionId) => void }>) {
  const [, setOpen] = useMenuOpenState()
  return (
    <MenuItemButton icon={<IconSlidersTwoOutlineRegular />} onSelect={() => {
      setOpen(false)
      requestSettings(sessionId)
    }}>{t('chat.title')}</MenuItemButton>
  )
}

/**
 * Keep the dialog mounted independently of the sidebar menu.
 * @param props - Target store, commands and localized copy.
 * @returns The selected chat's editor, if open.
 */
export function ChatSettingsDialog({
  useSettingsTarget, dismiss, load, save, t,
}: PropsRuntime<'shell.overlay'> & PropsLocale<'workspace'> & InjectFace<ChatSettingsInjected>) {
  const sessionId = useSettingsTarget(value => value)
  return sessionId === null ? null : (
    <Editor key={sessionId} sessionId={sessionId} load={load} save={save} dismiss={dismiss} t={t} />
  )
}

function Editor({ sessionId, load, save, dismiss, t }: PropsLocale<'workspace'> &
  Pick<ChatSettingsInjected, 'load' | 'save' | 'dismiss'> & { sessionId: SessionId }) {
  const [options, setOptions] = useState<ChatOptions>()
  const [failure, setFailure] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    void load(sessionId, controller.signal).then((value) => {
      if (!controller.signal.aborted) setOptions(value)
    }, (error: unknown) => {
      if (!controller.signal.aborted) setFailure(error instanceof Error ? error.message : String(error))
    })
    return () => { controller.abort() }
  }, [sessionId, load])
  if (options === undefined) return (
    <Modal open title={t('chat.title')} closeLabel={t('chat.close')} onClose={dismiss}>
      {failure === undefined ? <p role="status">{t('chat.loading')}</p> : <p role="alert">{failure}</p>}
    </Modal>
  )
  return <ChatSettings options={options} save={draft => save(sessionId, draft)} close={dismiss} t={t} />
}

function ChatSettings({ options, save, close, t }: PropsLocale<'workspace'> & {
  options: ChatOptions
  save: (draft: ChatOptions) => Promise<RemoteResult<void>>
  close: () => void
}) {
  const [format, setFormat] = useState(options.outputFormat)
  const [detail, setDetail] = useState(options.detail)
  const id = useId()
  const [instructions, setInstructions] = useState(options.instructions ?? '')
  const [temperature, setTemperature] = useState(String(options.temperature ?? ''))
  const [limit, setLimit] = useState(String(options.maxTokens ?? ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const submit = async (): Promise<void> => {
    if (!instructions.trim() && !format && !detail && !temperature && !limit && Object.keys(options).length === 0) {
      close()
      return
    }
    setBusy(true)
    try {
      const result = await save({
        ...format === undefined ? {} : { outputFormat: format },
        ...detail === undefined ? {} : { detail },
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
          setFormat(undefined); setDetail(undefined); setInstructions(''); setTemperature(''); setLimit(''); setError(undefined)
        }}>{t('chat.reset')}</Button>
        <Button variant="outline" disabled={busy} onClick={close}>{t('chat.cancel')}</Button>
        <Button type="submit" form={id} variant="primary" disabled={busy}>{t('chat.save')}</Button>
      </>}>
      <form id={id} className={css.settings} onSubmit={(event) => { event.preventDefault(); if (!busy) void submit() }}>
        <label>{t('chat.instructions')}
          <textarea data-modal-autofocus="" rows={4} maxLength={16384} placeholder={t('chat.example')}
            disabled={busy} value={instructions} onChange={(event) => { setInstructions(event.target.value) }} />
        </label>
        <div className={css.controls}>
          <label>{t('chat.format')}
            <select data-unset={format === undefined} disabled={busy} value={format ?? ''} onChange={(event) => {
              setFormat(event.target.value as ChatOptions['outputFormat'] || undefined)
            }}>
              <option value="">{format === undefined ? t('chat.formatExample') : t('chat.clear')}</option>
              <option value="text">{t('chat.text')}</option>
              <option value="markdown">{t('chat.markdown')}</option>
              <option value="json">{t('chat.json')}</option>
              <option value="csv">{t('chat.csv')}</option>
            </select>
          </label>
          <label>{t('chat.detail')}
            <select data-unset={detail === undefined} disabled={busy} value={detail ?? ''} onChange={(event) => {
              setDetail(event.target.value as ChatOptions['detail'] || undefined)
            }}>
              <option value="">{detail === undefined ? t('chat.detailExample') : t('chat.clear')}</option>
              <option value="concise">{t('chat.concise')}</option>
              <option value="detailed">{t('chat.detailed')}</option>
            </select>
          </label>
        </div>
        <div>
          <label htmlFor={id + '-range'}>{t('chat.temperature')}</label>
          <div className={css.temperature}>
            <input type="range" id={id + '-range'} min={0} max={2} step={0.01} disabled={busy}
              data-unset={!temperature} value={temperature || '0.7'} aria-valuetext={temperature || t('chat.unset')}
              onClick={(event) => { if (!temperature) setTemperature(event.currentTarget.value) }}
              onChange={(event) => { setTemperature(event.target.value) }} />
            <input type="number" aria-label={t('chat.value')} min={0} max={2} step="any" placeholder={t('chat.temperatureExample')}
              disabled={busy} value={temperature} onChange={(event) => { setTemperature(event.target.value) }} />
          </div>
        </div>
        <label>{t('chat.output')}
          <input type="number" min={1} max={2147483647} step={1} placeholder={t('chat.limitExample')}
            disabled={busy} value={limit} onChange={(event) => { setLimit(event.target.value) }} />
        </label>
        <p>{t('chat.hint')}</p>
        {error !== undefined && <p role="alert">{error}</p>}
      </form>
    </Modal>
  )
}
