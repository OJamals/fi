/**
 * Subscription sign-in plugin, browser half. It adds one account sign-in
 * section to the Models page for the providers whose value is a subscription
 * the user already holds — Claude Pro/Max, ChatGPT Plus/Pro, SuperGrok/X
 * Premium, Antigravity, OpenCode Console, and Ollama Cloud — with native route setup and editing.
 *
 * The search settings child slot reuses the authorization conversation with
 * search-specific grants. Native model editors adopt an existing grant or edit a route.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the Models page's SlotMap merge and editor owner props
// into this program.
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the ctx.remote merge into this program.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@fi/client-ui-web-search-preferences/client'
import { SearchSignIn, SEARCH_SIGNIN_KEYS } from './SearchSignIn.tsx'
import { SignInFooter } from './SignInFooter.tsx'
import type { SignInFooterInjected } from './SignInFooter.tsx'
import { AntigravityProviderEditor } from './AntigravityProviderEditor.tsx'
import type { AntigravityProviderEditorInjected } from './AntigravityProviderEditor.tsx'
import { serviceName, SignInStore, SUBSCRIPTION_PROVIDER_IDS } from './store.ts'
import { en, zh, type SignInKey } from './locales.ts'

export type { SignInFooterInjected, SignInFooterProps } from './SignInFooter.tsx'
export type { SignInAttempt, SignInPrompt, SignInRow, SignInState } from './store.ts'
export type { SignInKey } from './locales.ts'
export { applyFrame, selectOfferedRows, SignInStore } from './store.ts'
export { SUBSCRIPTION_PROVIDER_IDS } from './store.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The subscription sign-in card copy. */
    'fi.settings.model-signin': SignInKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'fi.settings.model-signin'

/**
 * Required services, including the authorization namespace owned by the
 * application Remote assembly.
 */
export const inject = ['slots', 'locale', 'remote', 'remote.authorization', 'remote.settings', 'remote.llm']

/**
 * Register the sign-in card and keep its flow list fresh on credential
 * invalidations.
 * @param ctx - client root context.
 * @returns disposal of the scoped fiber.
 */
export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  ctx.inject(['modelSubscriptions'], (scope) => {
    scope.effect(
      () => scope.modelSubscriptions.register(SUBSCRIPTION_PROVIDER_IDS, serviceName),
      'fi-model-signin: subscription model grouping',
    )
  })
  const scoped = ctx.inject(['slots', 'locale', 'remote.authorization', 'remote.settings', 'remote.llm'], (ctx) => {
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'fi-model-signin: copy dictionaries')

    const controller = new SignInStore(ctx)
    const searchController = new SignInStore(ctx, SEARCH_SIGNIN_KEYS)
    const t = ctx.locale.bind(NS) as SignInFooterInjected['t']

    ctx.inject(['modelSettingsSubscriptions'], (scope) => {
      scope.effect(() => {
        let registeredIds: readonly string[] = []
        let disposeRoutes: () => void = () => {}
        const syncRoutes = (): void => {
          const ids = controller.store.getSnapshot().rows.map(row => row.provider)
          // Models keeps API-key profiles in the main list even when a route also has a keyless entry.
          if (ids.includes('opencode-console')) ids.push('opencode')
          if (ids.length === registeredIds.length && ids.every((id, index) => id === registeredIds[index])) return
          disposeRoutes()
          registeredIds = ids
          disposeRoutes = scope.modelSettingsSubscriptions.register(ids, serviceName)
        }
        const unsubscribe = controller.store.subscribe(syncRoutes)
        syncRoutes()
        return () => { unsubscribe(); disposeRoutes() }
      }, 'fi-model-signin: offered subscription routes in Models settings')
    })

    // A grant committed anywhere — this card, a second tab, a CLI login —
    // moves the stored state these rows render, and the credential seam
    // announces exactly that. The card's own attempts refresh themselves.
    ctx.effect(() => {
      const refresh = (): void => { void controller.load(); void searchController.load() }
      const disposers = [
        ctx.remote.$on('credentials/reference-updated', refresh),
        // Grants are records, not references: a revoke — this surface's own,
        // another tab's, a CLI's — announces itself on this event, and
        // without it the section would keep hiding a deleted provider's
        // sign-in button behind the stale stored flag.
        ctx.remote.$on('credentials/record-updated', refresh),
        ctx.on('connection/reset', refresh),
      ]
      return () => {
        controller.dispose()
        searchController.dispose()
        for (const dispose of disposers) dispose()
      }
    }, 'fi-model-signin: pushed invalidations')

    // The Models section declares these child slots in its own registration.
    // Registration order is unconstrained, and registering into an
    // undeclared slot throws, so the registrations wait for the declarations
    // through slots.inject() — the same contract the Models page's own apply
    // uses for its parent slots. They re-run if the owner remounts.
    const operations: AntigravityProviderEditorInjected['operations'] = {
      read: async (ns) => {
        const response = await ctx.remote.settings.describe()
        if (!response.ok) throw new Error(response.error.message)
        const view = response.value.namespaces.find(view => view.ns === ns)
        if (view === undefined) throw new Error(`Settings namespace unavailable: ${ns}`)
        return view
      },
      discover: async (ns, provider) => {
        const response = await ctx.remote.llm.discoverModels(ns, { provider })
        if (!response.ok) throw new Error(response.error.message)
        return response.value
      },
      write: async (ns, ops, revision) => {
        const response = await ctx.remote.settings.mutate(ns, ops, revision)
        if (!response.ok) throw new Error(response.error.message)
      },
    }
    const injected = (): SignInFooterInjected & AntigravityProviderEditorInjected => ({
      controller,
      hooks: { snapshot: controller.store },
      t,
      operations,
    })
    void controller.load()
    void searchController.load()
    ctx.slots.inject('fi.search.sign-in', () => ctx.slots.register({
      name: 'fi.search.sign-in',
      inject: () => ({ controller: searchController, hooks: { snapshot: searchController.store }, t }),
    }, SearchSignIn))
    ctx.slots.inject('settings.models.provider-editor', () => ctx.slots.register({
      name: 'settings.models.provider-editor',
      key: 'fi-antigravity',
      inject: injected,
    }, AntigravityProviderEditor))
    ctx.slots.inject('settings.models.provider-editor', () => ctx.slots.register({
      name: 'settings.models.provider-editor',
      key: 'fi-opencode',
      inject: injected,
    }, AntigravityProviderEditor))
    ctx.slots.inject('settings.models.provider-editor', () => ctx.slots.register({
      name: 'settings.models.provider-editor',
      key: 'fi-ollama',
      inject: injected,
    }, AntigravityProviderEditor))
    ctx.slots.inject('settings.models.provider-editor', () => ctx.slots.register({
      name: 'settings.models.provider-editor',
      key: 'fi-subscriptions',
      inject: injected,
    }, AntigravityProviderEditor))
    ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
      name: 'settings.models.footer',
      id: NS,
      inject: injected,
    }, SignInFooter))
  })
  try {
    await scoped
  } catch (error) {
    await scoped.dispose()
    throw error
  }
  return async (): Promise<void> => {
    await scoped.dispose()
  }
}
