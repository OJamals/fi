/** The visible conversation owns the status subscription. Only the viewer can open a window preview. */
import { useEffect, useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { CuaActivity, CuaPreviewId } from '@deepseek-ai/dsh-cua/access-types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import css from './ComputerActivity.module.css'

interface ActivityFace {
  watch: (preview: CuaPreviewId | null, show: (value: CuaActivity | null) => void) => () => void
}

const labels = {
  reading: 'activityReading', typing: 'activityTyping', scrolling: 'activityScrolling',
  pointing: 'activityPointing', working: 'activityWorking',
} as const

/** Bind a stream to a managed session without exposing native application or window handles.
 * @param ctx Client remotes.
 * @param sessionId Conversation owning the dock.
 * @returns An activity source whose disposer ignores late frames.
 */
export function activityFace(ctx: Context, sessionId: SessionId): ActivityFace {
  return {
    watch(preview, show) {
      let closed = false
      const stopped = (): boolean => closed
      const clear = (): void => { if (!closed) show(null) }
      const stream = ctx.remote.$stream<CuaActivity | null>({
        name: 'Computer Use activity',
        open: signal => ctx.remote.pluginRegistryProbe.watchComputerUse(sessionId, preview, signal),
        ended: () => new Error('Computer Use activity ended'),
        carrierFailed: clear,
      })
      void (async () => {
        for await (const frame of stream) {
          if (stopped()) return
          show(frame.value)
          frame.accept()
        }
      })().catch(clear)
      return () => {
        closed = true
        void stream.dispose()
      }
    },
  }
}

type CardProps = ActivityFace & PropsLocale<'pluginManager'>

/** Display the active app and an opt-in preview without taking focus away from the conversation.
 * @param props One session's stream and translated copy.
 * @returns A compact activity row or nothing while idle.
 */
export function ActivityCard({ watch, t }: CardProps): ReactNode {
  const [status, setStatus] = useState<CuaActivity | null>(null)
  const [selected, select] = useState<CuaPreviewId | null>(null)
  const [visible, setVisible] = useState(!document.hidden)
  useEffect(() => {
    const update = (): void => {
      setVisible(!document.hidden)
      select(null)
      setStatus(null)
    }
    document.addEventListener('visibilitychange', update)
    return () => { document.removeEventListener('visibilitychange', update) }
  }, [])
  useEffect(() => {
    if (!visible) return
    return watch(selected, (next) => {
      if (next?.preview !== selected) select(null)
      setStatus(previous => next && next.preview === selected && selected && previous?.preview === selected
        && previous.png && !next.png && !next.unavailable ? { ...next, png: previous.png } : next)
    })
  }, [visible, watch, selected])
  if (!visible || !status) return null
  const opened = selected !== null && selected === status.preview
  return (
    <section className={css.card} aria-label={t('computerUse')}>
      <div className={css.row}>
        <StateDot state="ongoing" />
        <span role="status" className={css.label}>{t(labels[status.action])} <strong>{status.application}</strong></span>
        {status.preview && <Button size="sm" variant="outline" onClick={() => {
          select(opened ? null : status.preview)
          if (opened) setStatus({ application: status.application, action: status.action, preview: status.preview })
        }}>{t(opened ? 'previewClose' : 'previewOpen')}</Button>}
      </div>
      {opened && (status.unavailable ? <div role="alert">{t('previewUnavailable')}</div>
        : status.png ? <img className={css.frame} src={'data:image/png;base64,' + status.png} alt={status.application} />
          : <div role="status">{t('previewWaiting')}</div>)}
    </section>
  )
}

/** Mount the monitor for the running turn only. Session navigation forgets the prior selection.
 * @param props Dock bindings and running state.
 * @returns The session-owned card when a turn is active.
 */
export function ComputerActivity({ useSession, sessionId, watch, t }: PropsRuntime<'conversation.input.dock'> & CardProps): ReactNode {
  const running = useSession(state => state.running)
  return running ? <ActivityCard key={sessionId} watch={watch} t={t} /> : null
}
