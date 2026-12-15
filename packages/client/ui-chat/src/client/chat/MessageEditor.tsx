/** Edit an admitted human message without overwriting the original chat or its draft. */
import { useEffect, useState } from 'react'
import type { SessionRevision, SessionRewindPreview } from '@deepseek-ai/dsh-api-session-controller/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import css from './MessageEditor.module.css'

/** Host-backed actions bound to the chat that owns this message. */
export interface RevisionActions {
  review: (seq: number, signal: AbortSignal) => Promise<SessionRewindPreview | null>
  /** Open the new chat unless navigation changed. A failed title update leaves the sent revision intact. */
  revise: (revision: SessionRevision) => Promise<void>
}

/**
 * Send the original or edited text from the same point in history.
 * @param props - durable message and session actions.
 * @returns the open editor with an optional Git file review.
 */
export function MessageEditor({ seq, text, attachments, review, revise, dismiss, t }: RevisionActions & {
  seq: number
  text: string
  attachments: boolean
  dismiss: () => void
  t: ChatViewSlotProps['t']
}) {
  const [draft, setDraft] = useState(text)
  const [plan, setPlan] = useState<SessionRewindPreview | null>()
  const [restore, setRestore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void review(seq, controller.signal).catch(() => null).then((value) => {
      if (!controller.signal.aborted) setPlan(value)
    })
    return () => { controller.abort() }
  }, [review, seq])
  const close = () => { if (!busy) dismiss() }
  const canSend = !busy && (attachments || draft.trim() !== '')
  const submit = async () => {
    if (!canSend) return
    setBusy(true)
    setFailed(false)
    try {
      await revise({
        messageSeq: seq,
        text: draft,
        ...restore && plan ? { restoreToken: plan.token } : {},
      })
      dismiss()
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }
  return (
    <div className={css.form} data-message-editor>
      <textarea
        autoFocus
        aria-label={t('revision.message')}
        className={css.draft}
        value={draft}
        disabled={busy}
        rows={3}
        onChange={(event) => { setDraft(event.currentTarget.value) }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close()
          } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            event.stopPropagation()
            void submit()
          }
        }}
      />
      <span>{t('revision.description')}</span>
      {plan && (
        <div>
          <label className={css.restore}>
            <input type="checkbox" checked={restore} disabled={busy} onChange={(event) => { setRestore(event.currentTarget.checked) }} />
            {t('revision.restore')}
          </label>
          <details>
            <summary>{t('revision.files', { count: plan.paths.length })} {plan.head && <code>{plan.head.slice(0, 8)}</code>}</summary>
            {t('revision.scope')}
            {plan.paths.map(path => <code key={path} className={css.path}>{path}</code>)}
          </details>
        </div>
      )}
      {failed && <span role="alert" className={css.error}>{t(restore ? 'revision.conflict' : 'revision.failed')}</span>}
      <div className={css.actions}>
        <Button disabled={busy} onClick={close}>{t('cancel')}</Button>
        <Button variant="primary" disabled={!canSend} onClick={() => { void submit() }}>{t('revision.send')}</Button>
      </div>
    </div>
  )
}
