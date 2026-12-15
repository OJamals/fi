/** Sidebar chat deletion and confirmation, kept alive outside the row menu. */
import { useState } from 'react'
import { Button, IconTrashOutlineRegular, MenuItemButton, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionMenuItemProps } from '../contract/slots.ts'
import css from '../rows/WorkspaceBrowser.module.css'

/** The selected row's identity and title at the time the menu closed. */
export interface DeleteTarget {
  sessionId: SessionId
  displayTitle: string
}

/** Confirmation state and the command that outlive the sidebar row. */
export interface DeleteInjected {
  hooks: { deletion: HostObservable<DeleteTarget | null> }
  dismiss: () => void
  deleteChat: (id: SessionId) => Promise<void>
}

/**
 * Request confirmation for an ordinary or archived chat.
 * @param props - selected row and menu controls.
 * @returns the destructive menu item.
 */
export function DeleteSessionMenuItem({
  sessionId, displayTitle, useMenuOpenState, requestDelete, t,
}: SessionMenuItemProps<{ requestDelete: (target: DeleteTarget) => void }>) {
  const [, setOpen] = useMenuOpenState()
  return (
    <MenuItemButton danger icon={<IconTrashOutlineRegular />} onSelect={() => {
      setOpen(false)
      requestDelete({ sessionId, displayTitle })
    }}>
      {t('menu.deleteChat')}
    </MenuItemButton>
  )
}

/**
 * Confirm removal with the safe action focused. Keep the dialog open on failure.
 * @param props - deletion request, command and locale.
 * @returns the confirmation or nothing when no row is pending.
 */
export function DeleteSessionDialog({
  useDeletion, dismiss, deleteChat, t,
}: PropsRuntime<'shell.overlay'> & PropsLocale<'workspace'> & InjectFace<DeleteInjected>) {
  const target = useDeletion(value => value)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (target === null) return null
  const close = () => {
    if (busy) return
    setFailed(false)
    dismiss()
  }
  const confirm = async () => {
    setBusy(true)
    setFailed(false)
    try {
      await deleteChat(target.sessionId)
      dismiss()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('close')}
      title={t('deleteChat.title')}
      description={t('deleteChat.description', { title: target.displayTitle })}
      footer={(
        <>
          <Button data-modal-autofocus variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
          <Button variant="outline" className={css.deleteAction} disabled={busy} onClick={() => { void confirm() }}>
            {t('menu.deleteChat')}
          </Button>
        </>
      )}
    >
      {failed && <div role="alert" className={css.renameError}>{t('deleteChat.failed')}</div>}
    </Modal>
  )
}
