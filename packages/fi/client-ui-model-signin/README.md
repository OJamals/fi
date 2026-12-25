---
description: "The Models-page subscription sign-in section for users reaching Claude Pro/Max, ChatGPT Plus/Pro, and SuperGrok/X Premium inference, and maintainers extending which providers it offers."
kind: "package-reference"
---

# @fi/client-ui-model-signin

## Summary

Opening a saved subscription loads the available models automatically. Refresh failures leave saved choices editable.

Choose **Sign in with your subscription** in Models to connect an existing account. The selector lists the services available on this host. Use the API-key field for providers that require a key. When the section is narrow, the selected provider’s status and actions move below the selector.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount it in a browser composition that also mounts the Models page and [`@fi/api-authorization-controller`](../api-authorization-controller/README.md); [`@fi/authorization-bundle`](../authorization-bundle/README.md) composes all of it.

### What the user sees

Select **claude**, **codex**, **grok** or **opencode** for a Claude, ChatGPT, xAI or OpenCode Console subscription respectively. **Add provider** starts sign-in and creates the provider entry. **Set up provider** uses an existing grant. The result shows how many models the entry serves. Expand the count to view them. Keyless opencode entries appear below these controls. Zen API-key profiles stay in the main Models list.

A signed-in provider shows **Sign in again**, which replaces the stored credential, and **Remove sign-in**, which revokes the stored grant without touching its settings entry. The selector only changes the visible provider; it never starts authentication or changes inference selection. An unfinished local authorization or adoption disables the selector. A live sign-in conversation names its provider, while a completed adoption selects its provider and shows that result. The section refreshes on `credentials/record-updated` and `credentials/reference-updated`, so a grant deleted anywhere re-offers sign-in. It renders loading and failed list states with retry, checks every unary Remote reply, and preserves a rejected action's diagnostic. Starting an operation clears an earlier adoption banner, while an operation identity prevents a dismissed or superseded sign-in from publishing a late adoption result.

Antigravity, OpenCode Console, and Ollama Cloud's **Add provider** editors adopt an already-stored grant; without one, they direct the person back to this section. Configured subscription routes share the Models page's name and model editor. **Fetch models** opens a searchable catalog; **Add selected** updates the draft, and **Apply** writes edited fields at the opening settings revision. Adding every fetched model [keeps the list automatic](../../client/ui-settings-models/README.md#editing-a-provider). **Restore defaults** removes the selection override. Native routes retain ID arrays, while pi-ai retains model metadata and advanced settings. Discovery failures and write conflicts retain the draft. Cancel discards unsaved edits; a pending save holds the action row. Older Models slot owners without the shared renderer retain the native editor fallback.

The `fi.search.sign-in` slot supplies search settings with a separate store using the same authorization conversation. It offers Exa, Parallel, Tavily, and Firecrawl vendor OAuth grants plus the four native subscription-search families. Vendor grants never enter the Models list. Sign-in, reauthentication, cancellation, retry, and vendor grant removal stay in the search card; saving search preferences remains a separate action.

### Offering another provider

The sign-in selector, subscription settings and composer use lowercase service names. Credential keys and stored profile names remain unchanged.

`SUBSCRIPTION_PROVIDER_IDS` in `src/client/store.ts` defines the route IDs and order. `OFFERED` derives their credential keys. The plugin contributes offered routes to `ctx.modelSettingsSubscriptions` and the static IDs to `ctx.modelSubscriptions`. The selector accepts OAuth, device approval for opencode and ollama cloud, and account keys for cline.

The selector also offers GitHub Copilot, Cursor, Kiro, and Cline Free/Pass. Cline's scoped account-key flow is offered alongside OAuth and device approval; generic API-key providers remain on the Models page. The four native routes use the `fi-subscriptions` editor and ids-only model selections.

<a id="understand-the-implementation"></a>
## Understand the implementation

Registration goes through `settings.models.footer` and the keyed `settings.models.provider-editor` slot. The native editors use the footer's store for setup and the settings and LLM Remote operations for profile editing and discovery. The section's row set is the package's `OFFERED` whitelist joined to registered Host flows; `listAdoptable` supplies the credential-scope-to-route mapping. The footer keeps selection locally, derives the active provider from an unfinished attempt, and falls back to the first remaining provider after an external refresh removes the selection.

The store holds one attempt at a time and folds each stream frame into it. `applyFrame` is pure over that state: a `withdraw` retires only the question currently on screen, and a settlement clears any question still showing. Each sign-in, adoption, and removal has an operation identity, so a late Remote response cannot alter a newer snapshot. Disposal retires pending operations, including successful grant revocations, before they can publish. No secret is held in this state — a typed answer goes straight back out over `answer` and the draft is dropped.

<a id="further-exploration"></a>
## Further Exploration

- [`@fi/api-authorization-controller`](../api-authorization-controller/README.md) — the Remote namespace this card drives.
- [`@deepseek-ai/dsh-client-ui-settings-models`](../../client/ui-settings-models/README.md) — the page it extends, and the slot contract it registers into.
- [`@deepseek-ai/dsh-client-ui-model-selection`](../../client/ui-model-selection/README.md) — the display-only subscription grouping it contributes to.
- [Agent Note: Subscription OAuth sign-in in Models settings](../../../.agents/notes/implemented/feature/2026-09-11-subscription-oauth-sign-in.md)
- [Agent Note: Subscription providers in the composer model picker](../../../.agents/notes/implemented/feature/2026-09-15-subscription-model-picker-section.md)

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Revoking a sign-in deletes the grant but leaves the settings entry standing; deleting that entry is the Models page's own action, so an expired-token reset does not rewrite provider configuration.

- The section reloads its rows on credential invalidations (`reference-updated` for keys and `record-updated` for grants) and after its own operations; an OAuth completion in a second tab announces itself through the same record event.

<a id="dev-note"></a>
### Dev Note

The tests use scripted Remote replies, including a manually released adoption response, to cover response failures and superseded asynchronous work.

**Runtime invariant:** No companion is published. The Host is the single fact source; the card's state is rebuilt from `list` and from the frames of the attempt it started.
