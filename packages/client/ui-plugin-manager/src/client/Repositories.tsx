/** Repository choices and install actions share the global registry revision with local imports. */
import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { IntegrationRequest, IntegrationSettings } from '@deepseek-ai/dsh-plugin-compat/types'
import type { Translate } from './presentation.ts'
import css from './IntegrationPage.module.css'

/**
 * Show the initial curated plugins and any marketplace catalogs the user retrieved.
 * @param props - global settings, pending action and registry dispatcher.
 * @returns the repository form and searchable catalog.
 */
export function Repositories({ t, settings, pending, run }: {
  t: Translate
  settings: IntegrationSettings
  pending: IntegrationRequest | undefined
  run: (action: IntegrationRequest) => Promise<IntegrationSettings | null | undefined>
}): ReactNode {
  const [repo, setRepo] = useState('')
  const [query, setQuery] = useState('')
  const [remove, setRemove] = useState('')
  const { revision, repositories, plugins } = settings
  const busy = !!pending
  return <>
    <form className={css.row} onSubmit={(event) => {
      event.preventDefault()
      if (!busy && repo.trim()) void run({ action: 'repository', operation: 'add', revision, repo }).then((next) => { if (next) setRepo('') })
    }}>
      <Input className={clsx(css.grow)} aria-label={t('repo')} placeholder={t('repoHint')} value={repo}
        onChange={(event) => { setRepo(event.target.value) }} />
      <Button type="submit" variant="primary" size="sm" disabled={busy || !repo.trim()}>{t('addRepo')}</Button>
    </form>
    <Input type="search" aria-label={t('searchPlugins')} placeholder={t('searchPlugins')} value={query} onChange={(event) => { setQuery(event.target.value) }} />
    <div className={css.catalog}>
      {repositories?.map((source) => {
        const entries = source.plugins.filter(plugin =>
          [source.repo, source.origin, plugin.name, plugin.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
        return <section key={source.repo} className={css.box}>
          <div className={css.row}>
            <div className={css.grow}><strong>{source.origin}</strong><div>{source.repo}</div></div>
            {remove === source.repo ? <>
              <Button size="sm" onClick={() => { setRemove('') }}>{t('cancel')}</Button>
              <Button size="sm" disabled={busy} onClick={() => {
                void run({ action: 'repository', operation: 'remove', revision, repo: source.repo }).then(() => { setRemove('') })
              }}>{t('confirmRemove')}</Button>
            </> : <>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => {
                void run({ action: 'repository', operation: 'refresh', revision, repo: source.repo })
              }}>{t('refresh')}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setRemove(source.repo) }}>{t('removeRepo')}</Button>
            </>}
          </div>
          <div className={css.entries}>
            {entries.length === 0 && <span className={css.hint}>{t('noMatches')}</span>}
            {entries.map(({ name, description }) => {
              const installed = plugins.some(plugin => plugin.name === name && plugin.origin === source.origin)
              const installing = pending?.action === 'install' && pending.repo === source.repo && pending.name === name
              return <div className={css.item} key={name}>
                <div className={css.grow}>
                  <span className={css.name}>{name}</span>
                  {description && <div className={css.hint}>{description}</div>}
                </div>
                <Button size="sm" variant="outline" disabled={busy || installed} aria-label={t('installNamed', { name })}
                  onClick={() => { void run({ action: 'install', revision, repo: source.repo, name }) }}>
                  {t(installed ? 'alreadyInstalled' : installing ? 'installingPlugin' : 'installPlugin')}
                </Button>
              </div>
            })}
          </div>
        </section>
      })}
    </div>
  </>
}
