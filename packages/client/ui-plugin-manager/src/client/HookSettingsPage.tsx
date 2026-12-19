/** Review and approve local shell commands for individual session events. */
import { useState, type ReactNode } from 'react'
import { Button, Input, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  HookChange, HookCommand, HookEvent, HookSettings, IntegrationRequest, IntegrationSettings, ManagedPluginItem, ManagedPluginOrigin,
} from '@deepseek-ai/dsh-plugin-compat/types'
import type { Translate } from './presentation.ts'
import css from './IntegrationPage.module.css'

type Saved = HookSettings['commands'][number]
type Draft = Saved | 'new'
type Run = (action: IntegrationRequest) => Promise<IntegrationSettings | null | undefined>
const events: readonly HookEvent[] = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop']

/**
 * Show the command and the conditions reviewed before switching it on.
 * @param props - localized labels and the original command, before path expansion.
 * @returns a preview shared by Settings and the plugin's own page.
 */
export function HookDetails({ t, hook }: { t: Translate; hook: HookCommand | undefined }): ReactNode {
  if (!hook) return <div className={css.hint}>{t('noHookPreview')}</div>
  return <>
    <code className={css.command}>{hook.command}</code>
    <div className={css.hint}>
      {hook.matcher && <><code>{hook.matcher}</code> · </>}
      {hook.timeoutSec ? t('hookDuration', { seconds: hook.timeoutSec }) : t('hookDefault')}
    </div>
  </>
}

/**
 * Edit custom hooks and switch imported hooks using the original plugin item approvals.
 * @param props - the committed registry, pending state, status notice and host action.
 * @returns settings for the next sessions across workspaces.
 */
export function HookSettingsPage({ t, settings, busy, run, message }: {
  t: Translate
  settings: IntegrationSettings
  busy: boolean
  run: Run
  message: ReactNode
}): ReactNode {
  const [editor, setEditor] = useState<Draft>()
  const [removing, setRemoving] = useState<Saved | ManagedPluginItem>()
  const { paused = false, commands = [] } = settings.hooks ?? {}
  const { revision } = settings
  const plugins = settings.plugins.filter(plugin => plugin.items.some(item => item.kind === 'hook')
    || plugin.diagnostics.some(issue => issue.code === 'unsupported-hook'))
  const change = async (update: HookChange): Promise<void> => {
    if (await run({ action: 'hook', revision, change: update })) {
      setEditor(undefined)
      setRemoving(undefined)
    }
  }
  const edit = (draft: Draft): (void) => {
    setRemoving(undefined)
    setEditor(draft)
  }
  const dialect = (name: ManagedPluginOrigin): string => t(name === 'claude' ? 'hookClaude' : 'hookCodex')
  return <>
    <div className={css.row}>
      <div className={css.grow}>
        <strong>{t('hooksEnabled')}</strong>
        <div>{t('newSessions')}</div>
        {paused && <div role="status">{t('hooksPaused')}</div>}
      </div>
      <Switch label={t('hooksEnabled')} checked={!paused} disabled={busy || !!editor}
        onChange={(enabled) => { void change({ action: 'pause', paused: !enabled }) }} />
    </div>
    {message}
    <div className={css.row}>
      <strong>{t('customHooks')}</strong>
      <div className={css.row}>
        <Button size="sm" disabled={busy} onClick={() => { void run({ action: 'list' }) }}>{t('refresh')}</Button>
        <Button size="sm" variant="primary" disabled={busy || !!editor} onClick={() => { edit('new') }}>{t('addHook')}</Button>
      </div>
    </div>
    {editor ? <HookEditor draft={editor} t={t} busy={busy} cancel={() => { setEditor(undefined) }}
      save={(update) => { void change(update) }} /> : null}
    {!commands.length && !editor && <div className={css.hint}>{t('noHooks')}</div>}
    {commands.map(row => <div key={row.id} className={css.box}>
      <div className={css.row}>
        <strong>{row.event} · {dialect(row.dialect)}</strong>
        <div className={css.row}>
          {removing === row ? <>
            <Button size="sm" disabled={busy} onClick={() => { setRemoving(undefined) }}>{t('cancel')}</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { void change({ action: 'delete', id: row.id }) }}>{t('confirmRemove')}</Button>
          </> : <>
            <Button size="sm" disabled={busy || !!editor} onClick={() => { edit(row) }}>{t('edit')}</Button>
            <Button size="sm" disabled={busy || !!editor} onClick={() => { setRemoving(row) }}>{t('remove')}</Button>
          </>}
          <Switch label={t('enableServer', { name: row.event + ' · ' + dialect(row.dialect) })}
            checked={row.enabled} disabled={busy || !!editor}
            onChange={(enabled) => { void change({ action: 'toggle', id: row.id, enabled }) }} />
        </div>
      </div>
      <HookDetails t={t} hook={row} />
    </div>)}
    <strong>{t('pluginHooks')}</strong>
    {!plugins.length && <div className={css.hint}>{t('noPluginHooks')}</div>}
    {plugins.map(plugin => <section key={plugin.id} className={css.box}>
      <div><strong>{plugin.name} · {dialect(plugin.origin)}</strong>
        <div className={css.hint}>{plugin.path}</div>
        {!plugin.enabled && <div>{t('pluginDisabled')}</div>}
      </div>
      {plugin.diagnostics.filter(issue => issue.code === 'unsupported-hook').map((issue, index) =>
        <div key={index} className={css.hint}>{issue.message}</div>)}
      {plugin.items.filter(item => item.kind === 'hook').map(item => <div key={item.id} className={css.item}>
        <div className={css.grow}><strong>{item.name}</strong><HookDetails t={t} hook={item.hook} /></div>
        <div className={css.row}>
          <Switch label={t('enableServer', { name: plugin.name + ' · ' + item.name })}
            disabled={busy || !!editor || (!item.enabled && (!plugin.enabled || !item.hook))} checked={item.enabled}
            onChange={(enabled) => { void run({ action: 'enable', revision, enabled, target: { kind: 'hook', pluginId: plugin.id, itemId: item.id } }) }} />
          {removing === item ? <>
            <span className={css.hint}>{t('removeHookHint')}</span>
            <Button size="sm" disabled={busy} onClick={() => { setRemoving(undefined) }}>{t('cancel')}</Button>
            <Button size="sm" variant="outline" disabled={busy}
              onClick={() => { void change({ action: 'remove-imported', pluginId: plugin.id, itemId: item.id }) }}>
              {t('confirmRemove')}
            </Button>
          </> : <Button size="sm" variant="ghost" disabled={busy || !!editor}
            aria-label={t('removeNamed', { name: plugin.name + ' · ' + item.name })}
            onClick={() => { setRemoving(item) }}>{t('remove')}</Button>}
        </div>
      </div>)}
    </section>)}
  </>
}

function HookEditor({ t, draft, busy, save, cancel }: {
  t: Translate
  draft: Draft
  busy: boolean
  save: (update: HookChange) => void
  cancel: () => void
}): ReactNode {
  const initial = draft === 'new' ? undefined : draft
  const [dialect, setDialect] = useState(initial?.dialect ?? 'claude')
  const [event, setEvent] = useState(initial?.event ?? 'SessionStart')
  const [command, setCommand] = useState(initial?.command ?? '')
  const [matcher, setMatcher] = useState(initial?.matcher ?? '')
  const [seconds, setSeconds] = useState(String(initial?.timeoutSec ?? ''))
  const hasMatcher = event !== 'Stop' && event !== 'UserPromptSubmit'
  const pattern = hasMatcher ? matcher.trim() : ''
  let invalid = false
  if (pattern && pattern !== '*') {
    try { new RegExp(pattern) } catch (_error) { invalid = true }
  }
  return <form className={css.box} onSubmit={(e) => {
    e.preventDefault()
    if (!busy && !invalid && command.trim()) save({
      action: 'save', ...initial && { id: initial.id },
      hook: { dialect, event, command, ...pattern && { matcher: pattern }, ...seconds && { timeoutSec: Number(seconds) } },
    })
  }}>
    <strong>{t(initial ? 'editHook' : 'addHook')}</strong>
    <fieldset disabled={busy} className={css.stack}>
      <div className={css.columns}>
        <label className={css.field}>{t('hookDialect')}
          <select value={dialect} onChange={(e) => {
            setDialect(e.target.value === 'codex' ? 'codex' : 'claude')
            if (event.startsWith('Subagent')) { setEvent('SessionStart'); setMatcher('') }
          }}>
            <option value="claude">{t('hookClaude')}</option>
            <option value="codex">{t('hookCodex')}</option>
          </select>
        </label>
        <label className={css.field}>{t('hookEvent')}
          <select value={event} onChange={(e) => { setEvent(e.target.value as HookEvent); setMatcher('') }}>
            {events.filter(point => dialect === 'claude' || !point.startsWith('Subagent')).map(point =>
              <option value={point} key={point}>{point}</option>)}
          </select>
        </label>
      </div>
      <label className={css.field}>{t('hookCommand')}
        <textarea required rows={3} spellCheck={false} value={command} onChange={(e) => { setCommand(e.target.value) }} />
      </label>
      <div className={css.columns}>
        {hasMatcher && <label className={css.field}>{t('hookMatcher')}
          <Input value={matcher} aria-invalid={invalid} onChange={(e) => { setMatcher(e.target.value) }} />
          {invalid ? <span className={css.error} role="alert">{t('hookPatternError')}</span>
            : <span className={css.hint}>{t(event === 'SessionStart' ? 'hookStartHint' : event.startsWith('Subagent') ? 'hookAgentHint' : 'hookToolHint')}</span>}
        </label>}
        <label className={css.field}>{t('hookTimeout')}
          <Input type="number" min={0.001} step={0.001} max={2147483.647} placeholder={t('hookDefault')}
            value={seconds} onChange={(e) => { setSeconds(e.target.value) }} />
        </label>
      </div>
      <div className={css.item}>
        <div className={css.grow}>{t('hookConsent')}</div>
        <Button type="button" size="sm" onClick={cancel}>{t('cancel')}</Button>
        <Button type="submit" size="sm" variant="primary" disabled={invalid || !command.trim()}>{t('saveHook')}</Button>
      </div>
    </fieldset>
  </form>
}
