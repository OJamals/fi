/** User controls for the default subagent route and per-session model permissions. */

import { useId, useRef, useState } from 'react'
import { Button, IconChevronDownOutlineRegular, Input, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  SubagentModelCandidate,
  SubagentModelSelectionCardFace,
  SubagentModelSelectionCardState,
} from './subagent-model-selection-card-controller.ts'
import css from './SubagentModelSelectionFields.module.css'
import fieldCss from './SubagentDefaultModelField.module.css'

/** Plain model state and callbacks supplied by the owning Subagent card. */
export type SubagentModelSelectionFieldsProps = PropsLocale<'settings.subagent'>
  & Pick<SubagentModelSelectionCardFace, 'toggleEnabled' | 'toggleModel' | 'retryCatalog' | 'selectDefault' | 'setAvailableModels'>
  & { state: SubagentModelSelectionCardState }

function ModelList({ t, state, selectDefault, toggleModel, setAvailableModels, mode }: SubagentModelSelectionFieldsProps & {
  mode: 'default' | 'allowed'
}) {
  const [query, setQuery] = useState('')
  const choosing = mode === 'default'
  const candidates = choosing ? state.defaultCandidates : state.candidates
  const available = candidates.filter(model => model.available)
  const allSelected = available.every(model => model.selected)
  const disabled = !state.writable || state.saving
  const terms = query.trim().toLowerCase().split(/\s+/)
  const groups = new Map<string, SubagentModelCandidate[]>()
  const unavailable: SubagentModelCandidate[] = []
  for (const candidate of candidates) {
    const { model, modelName, provider, providerName } = candidate
    const text = `${provider}/${model} ${providerName} ${modelName}`.toLowerCase()
    if (!terms.every(term => text.includes(term))) continue
    if (!candidate.available) unavailable.push(candidate)
    else {
      const group = groups.get(provider)
      if (group) group.push(candidate)
      else groups.set(provider, [candidate])
    }
  }
  const row = (model: SubagentModelCandidate) => {
    const name = (
      <span>
        <span className={css.modelName}>{model.modelName}</span>
        <span className={css.route}>{`${model.provider}/${model.model}`}</span>
      </span>
    )
    return choosing
      ? <button key={model.key} type="button" className={css.choice}
        aria-label={`${model.modelName} ${model.provider}/${model.model}`}
        aria-pressed={model.selected} disabled={disabled} onClick={() => { selectDefault(model.key) }}>{name}</button>
      : <label key={model.key} className={css.model}>
        <input type="checkbox" checked={model.selected} disabled={disabled} onChange={() => { toggleModel(model.key) }} />
        {name}
        {!model.available && <span className={css.unavailable}>{t('subagentModelSelectionUnavailable')}</span>}
      </label>
  }
  return (
    <fieldset className={css.selection}>
      <legend>{t(choosing ? 'subagentDefaultModel' : 'subagentModelSelectionAllowed')}</legend>
      <div className={css.search}>
        <Input type="search" autoFocus={choosing} aria-label={t('modelSearch')} placeholder={t('modelSearch')}
          value={query} onChange={(event) => { setQuery(event.target.value) }} />
        {!choosing && available.length > 0 && !query.trim() && (
          <Button type="button" size="sm" variant="outline" disabled={disabled || state.catalogStatus !== 'ready'}
            onClick={() => { setAvailableModels(!allSelected) }}>
            {t(allSelected ? 'clearAvailable' : 'selectAvailable')}
          </Button>
        )}
      </div>
      {choosing && (
        <button type="button" className={css.choice} aria-pressed={state.defaultKey === undefined}
          onClick={() => { selectDefault(undefined) }}>{t('subagentDefaultModelInherit')}</button>
      )}
      <div className={css.models} key={query}>
        {[...groups].map(([provider, models]) => (
          <div key={provider} className={css.modelGroup}>
            <div className={css.providerName}>{models[0]?.providerName}</div>
            {models.map(row)}
          </div>
        ))}
        {unavailable.length > 0 && (
          <div className={css.modelGroup}>
            <div className={css.providerName}>{t('subagentModelSelectionUnavailableGroup')}</div>
            {unavailable.map(row)}
          </div>
        )}
        {groups.size === 0 && unavailable.length === 0 && state.catalogStatus === 'ready'
          && <p className={css.notice} role="status">{t(candidates.length ? 'modelNoMatch' : 'subagentModelSelectionEmpty')}</p>}
      </div>
    </fieldset>
  )
}

/**
 * Render independent default and permission choices over the full provider catalog.
 * @param props - locale copy, the card snapshot, and its actions.
 * @returns the model controls inside the shared card.
 */
export function SubagentModelSelectionFields(props: SubagentModelSelectionFieldsProps) {
  const { t, state } = props
  const defaultId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const disabled = !state.writable || state.saving
  if (open && disabled) setOpen(false)
  const selected = state.defaultCandidates.find(model => model.key === state.defaultKey)
  const label = selected === undefined ? t('subagentDefaultModelInherit')
    : selected.available ? `${selected.modelName} · ${selected.providerName}` : `${selected.provider}/${selected.model}`
  const close = (): void => {
    setOpen(false)
    trigger.current?.focus()
  }
  return (
    <>
      <div className={css.toggleRow}>
        <div className={css.permission}>
          <label id={`${defaultId}-label`} htmlFor={defaultId}>{t('subagentDefaultModel')}</label>
          <p className={css.hint} id={`${defaultId}-hint`}>
            {t('subagentDefaultModelHint')}
            {selected?.available === false && state.catalogStatus === 'ready'
              ? <span className={css.unavailable}> {t('subagentModelSelectionUnavailable')}</span>
              : null}
          </p>
        </div>
        <button type="button" ref={trigger} id={defaultId} className={fieldCss.select} disabled={disabled}
          aria-expanded={open} aria-controls={open ? `${defaultId}-options` : undefined}
          aria-labelledby={`${defaultId}-label ${defaultId}-value`} aria-describedby={`${defaultId}-hint`}
          onClick={() => { setOpen(!open) }}>
          <span id={`${defaultId}-value`} className={fieldCss.value}>{label}</span>
          <IconChevronDownOutlineRegular size={12} className={fieldCss.chevron} />
        </button>
      </div>
      <div className={css.catalog}>
        {state.catalogStatus === 'loading' && <p className={css.notice} role="status">{t('subagentModelSelectionLoading')}</p>}
        {state.catalogStatus === 'error' && <p className={css.invalid} role="alert">{t('subagentModelSelectionLoadFailed')}</p>}
        {state.catalogPartial && <p className={css.notice}>{t('subagentModelSelectionPartial')}</p>}
        <Button type="button" variant="ghost" size="sm" disabled={state.saving || state.catalogStatus === 'loading'}
          onClick={props.retryCatalog}>{t(state.catalogStatus === 'error' ? 'subagentModelSelectionRetry' : 'refreshModels')}</Button>
      </div>
      {open && (
        <div id={`${defaultId}-options`} onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation()
            close()
          }
        }}>
          <ModelList {...props} mode="default" selectDefault={(key) => {
            if (key !== state.defaultKey) props.selectDefault(key)
            close()
          }} />
        </div>
      )}
      <div className={css.permission}>
        <div className={css.toggleRow}>
          <span className={css.toggleLabel}>{t('subagentModelSelectionToggle')}</span>
          <Switch checked={state.enabled} label={t('subagentModelSelectionToggle')}
            disabled={disabled} onChange={props.toggleEnabled} />
        </div>
        <p className={css.hint}>{t(state.enabled ? 'subagentModelSelectionChoose' : 'subagentModelSelectionOff')}</p>
      </div>
      {state.enabled && state.candidates.length > 0 && <ModelList {...props} mode="allowed" />}
      {state.enabled && !state.candidates.length && state.catalogStatus === 'ready'
        && <p className={css.notice}>{t('subagentModelSelectionEmpty')}</p>}
      {state.invalid && <p className={css.invalid}>{t('subagentModelSelectionRequired')}</p>}
      {state.conflicted && <p className={css.conflict} role="status">{t('subagentModelSelectionConflict')}</p>}
    </>
  )
}
