---
description: "Models settings and product-onboarding plugin for the fi web client: provider rows, API-key management, model lists, and the model-universal first-run steps."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-models

Desktop product events use the optional [product analytics service](../product-analytics/README.md); ordinary Web interactions are excluded.

## Summary

Use Models to connect a provider, edit its model list or add a custom pi-ai route. The page combines provider information, settings and write-only credential status. Each row opens its own editor. Web users can start setup directly from the welcome dialog.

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

DeepSeek official is optional. **Remove** disables its route while preserving its configuration and default credential reference; **Add provider** restores it. Other removable rows delete their user-owned profile.

Saving credentials or a custom provider preserves the selected model. The user can select an available model from the composer.

Active providers appear first, followed by inactive providers; each group uses stable neutral provider-id order. Native subscription routes offered by the sign-in interface are excluded from the API provider selector; pi-ai providers remain available for API-key setup even when they also support subscriptions. The sign-in plugin supplies the subscription labels and preserves the stored provider IDs.

Open the Models page from the Settings navigation to see configured API-key providers in the main row list. Configured routes with no `apiKeyEnv` whose OAuth flows are offered by a mounted subscription interface appear below its sign-in controls, in the subscription area. Profiles with the `x-auth2api-provider` header also appear there, even when the native login plugin is disabled. A bridge such as OpenCode Console keeps its custom API editor, key reference, endpoint, headers and models. Ordinary API-key profiles stay in the main list. Both lists support editing and deletion. A whole-section provider whose key is not configured anywhere renders as its open setup card instead, but only in the first-run posture and only until the user closes that card. Each card kind owns its own open state, so closing one never discards a draft in another.

A provider with a stored catalog error remains visible with its diagnostic and edit/delete actions. Add actions are offered only for registered settings namespaces, so an unavailable namespace cannot leave a button that opens no editor. A rejected save leaves the editor open and displays the Host diagnostic.

Host configuration `credentialOnboarding` defaults to `true`. The model-universal setup step runs in every client that leaves it enabled, including Electron (`dshDesktop`); the welcome notice is Web-only. FI's authorization bundle disables the account UI and DeepSeek account routes, so FI Desktop uses model setup rather than the account introduction and can configure any provider. Other native shells can disable the automatic setup step with `credentialOnboarding: false`. Host publishes this public boolean through `webserver/index-inject`, and Client validates it before registering dialogs. It is page initialization data, not a durable completion marker.

### API keys

API-key inputs start empty and use `autocomplete="new-password"` to ask browsers not to autofill saved login passwords.

The primary field on an editor card is a single **API key** input — the page never asks for an environment-variable name. A typed key stores write-only through `credentials.set` under the profile's reference, deriving `<ROUTE>_API_KEY` when the profile has none, and the pi-ai profile records that derivation as `apiKeyEnv`, so `cordis.patch.yml` never carries a key value. Leaving a new pi-ai provider's key blank saves a reference-free profile and preserves provider-native authentication (for example the Bedrock credential chain or Vertex ADC). A row labels API-key state with a green solid dot only when a referenced credential is confirmed configured, and with a red solid dot only when a named reference is confirmed missing. A successful Apply emits a local accessible status message without echoing secret material.

### Editing a provider

Native subscription routes share a display-name field, model list, searchable **Fetch models** picker, **Restore defaults**, and Apply/Cancel actions. They do not offer an API-key field. Adapters storing model IDs expose only ID controls; pi-ai retains model names, capacities, input types, and its supported advanced endpoint/protocol settings. Edits preserve unrelated profile and model fields and use the opening settings revision.

**Add selected** with at least one model ticked keeps a route's list automatic when the rows then cover every fetched model, on every route that uses the shared model-list editor. A subscription or built-in provider drops its saved list, so new models appear as the provider adds them. A list that must stay turns on **Automatically include new models from this API** instead: this applies to custom routes and to built-in API routes with edited rows, and deleting a fetched row before saving undoes it. The saved list stays fixed when that setting is explicitly off, when a pi-ai subscription list holds rows that differ from the fetched ones (edited, added by hand, or saved before the catalog changed), or when a composition layer pins the list and the route has no such setting. DeepSeek keeps its list because it includes new models by default.

The collapsed “Customized settings” fold carries the curated extras: `baseURL` for both families (the deepseek placeholder shows the public endpoint), each adapter's model catalog, and the **display name** and **API protocol** of a pi-ai route the adapter does not ship. Profile `headers` remain deployment configuration in `cordis.patch.yml` or Cordis config and have no Models-page editor. The Provider ID stays fixed: it is the settings key, the name every other namespace and every logged session references, and the stem of a credential reference the page cannot read back to move. Reasoning effort is deliberately not among the editable fields: it is a per-model capability, so a provider-scoped control could only be set to a value some models reject. Each model row edits `id`, optional display `name`, optional `contextWindow`/`maxTokens`, and input types; unrelated model fields survive edits.

The DeepSeek API-key card uses the standard model-list editor, including **Fetch available models**, candidate selection, manual entries, and reset. Fetch uses the draft connection and offers live `/models` results; it does not save automatically or run when the card opens. Adopted models retain DeepSeek's `inputModalities` field. The card edits the `llm-deepseek` endpoint, credentials, and model catalog. Inference retains DeepSeek's supported Messages transport, with the default endpoint placeholder `https://api.deepseek.com/anthropic`; existing conversations and explicit provider settings remain valid.

Expand **Customized settings → Model options** to edit each model. Both provider families share the same row layout, labels, and icons: context window and max output tokens occupy two columns, and **Input types** occupies a separate row with **Text** and **Image** checkboxes. A row without an input declaration displays the installed model’s input types, then the provider default, then Text. Known pi-ai providers load their installed catalog without endpoint I/O; opening a row does not write an override. Explicit input selections take precedence, including text-only overrides of vision models. Checkbox edits save the selected types, with at least one type required. DeepSeek writes `inputModalities`; pi-ai writes `input`. Unchecking Image for DeepSeek also removes `imagePixelBudget` and `imageMaxBytes`, because the adapter rejects those limits without image input. Clearing the input field in `cordis.patch.yml` restores adapter inheritance; **Restore default models** resets the entire catalog override. Declare only input types the upstream model can actually process.

### Adding and deleting providers

**Add model provider** is the one entry to the add card, offered while any editor-backed settings namespace is mounted and enabled while either mode below can proceed. The card opens on a segmented mode switch with a one-line purpose beneath it: **Third-party model provider** carries the dormant-directory provider select over the provider editor — a bare-mounted `llm-pi-ai` offers its whole installed catalog before any route exists — and **Custom model API** carries the create form for a route pi-ai does not ship: a relay, a self-hosted server, or any other OpenAI- or Anthropic-compatible endpoint. A mode is offered only while its namespace is mounted; with one mode the card shows that form alone under the mode's name, and a mode whose namespace has nothing left to adopt or no protocol to declare is disabled with the reason as its hover text. A panel mounts the first time its mode is shown and stays mounted, hidden, while the card is open and its mode stays offered, so switching modes discards neither draft; the switch locks while either panel has a write or an endpoint interrogation in flight, since a switch underneath one would orphan its answer. Each tab controls its panel through ids, and closing either panel forgets the catalog draft's target. The custom form requires a unique **Provider ID**, an endpoint and a protocol. With no manual rows, **Create** queries the endpoint and saves the returned models with automatic discovery enabled. A failed or empty listing leaves the draft open. Adding rows restricts discovery to the saved list unless they cover every fetched model or the user enables automatic additions. The protocol picker names each protocol by its product name — OpenAI Chat Completions, OpenAI Responses, Anthropic Messages — while the stored value stays the schema identifier; a protocol the adapter adds before this page names it shows that identifier. The endpoint placeholder follows the selected protocol: OpenAI Chat Completions and Responses show `https://gateway.example/v1`, while Anthropic Messages shows `https://gateway.example` because its SDK appends `/v1/messages`. Changing the protocol preserves any address already entered. The endpoint must be a parseable HTTP or HTTPS URL; localhost, IPv4 and IPv6 literals, and custom ports remain valid. A syntax error blocks both discovery and creation at the field, while a request failure remains a separate provider error. **Fetch available models** asks the `llm/discoverModels` Remote about the endpoint the form shows, so adding a provider is one pass instead of save-then-return; the reply opens a searchable picker rather than being written, and nothing is written until **Add selected**. Each candidate displays its original model id in a monospace font to distinguish models with the same name. Rows stay on one line; hovering reveals the model name, falling back to the full id when no name is supplied. Selection and configuration retain the original model id. Each selected candidate copies its id, display name, context window, output-token cap, and disclosed input types into the editable row when disclosed, while an existing row retains its user-tuned values. Search matches model ids and optional display names without clearing hidden selections. **Select all** adds the visible results, while **Deselect all** clears the entire selection so hidden results cannot be adopted accidentally. Other rows are deletable only when the user layer alone carries their profile; every confirmation dialog names the provider.

### First-run dialogs

When automatic setup is enabled, a user with available providers and no usable default model can choose **Choose a model** to open Models or **Set up later** to finish this onboarding pass. Web shows these actions in the welcome dialog if the current notice is pending. If the default is available, the provider list is empty or the lookup fails, automatic setup stays hidden. A pending Web notice still offers **Continue**.

### Extension slots

The editor slot also supplies optional `renderSubscriptionEditor(modelFormat)`: `ids` keeps a string-array catalog, while `metadata` keeps model objects. Companion plugins can reuse the owner-rendered form without importing its React implementation. Existing slot replacements remain supported.

The section declares three seats for plugins distributed outside this repository, typed in [`src/client/slot-contract.ts`](src/client/slot-contract.ts) and exported from `./client`. `settings.models.provider-editor` (keyed) replaces the built-in editor for a directory row, dispatched with `entryKey = settingsNs`; its owner props carry the row, its configured state, read-only state, and close callback. The section keeps its built-in editor when no component is registered. `settings.models.provider-card` (keyed) renders inside every card that shows a directory row — a saved row's card in either location, its first-run setup posture, and the add-provider draft — dispatched with `entryKey = settingsNs` and owner props carrying the row's `ConfigurableProviderView`, its configured state, and its confirmed api-key credential state, so one registration under an adapter family's namespace receives every card of that family, hand-declared routes included; the hand-declared draft card has no directory row yet and dispatches nothing until saved. `settings.models.footer` (list) renders after the main rows and the add controls, before grouped subscription rows. A registrant activates through `ctx.slots.inject` with a type-only import of this package's `/client` entry; without registrants the editor keeps its default and the other seats render nothing. A subscription interface registers its currently offered OAuth route ids through `ctx.modelSettingsSubscriptions`, which moves matching keyless configured rows below that footer while leaving API-key profiles in the main list.

The Models page includes **DeepSeek Account** (`deepseek-account`). Its editor exposes the shared DeepSeek model catalog without API-key or base-URL inputs, and saves that catalog under the account route's own settings section (`llm-deepseek-account` by default), so an account edit never rewrites the `llm-deepseek` section the official route reads. The account row is hidden when its available model catalog is empty, including before sign-in and after sign-out; it returns when account models become available.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The page never holds a full settings section: it holds only the REDACTED descriptor, so every edit lands as `settings.mutate` path ops against the stored section — a set per changed field, an unset per cleared one, and either `enabled: false` for DeepSeek or a single unset for a deleted user-owned provider profile.

### Validation

A typed API key is judged on its own field: after trimming, it must be non-empty and every character must be printable ASCII (`[\x21-\x7E]`), which is exactly what an HTTP header value can carry — the twin of `normalizeApiKey` in `@deepseek-ai/dsh-llm`, mirrored here because the source-plane split forbids importing it. A value matching a pasted `NAME=value` environment line or wrapped in matching quotes is refused as the same format failure. Empty ids, duplicate ids, empty explicit names, and unreadable, non-positive, or fractional capacities fail before any write. DeepSeek's `models` is one replace-by-value array: the editor shows inherited effective rows until the first model edit materializes the complete array in the user layer, while reset unsets that override.

### Concurrency and credentials

Each settings write carries the card's current `revision`, so a concurrent write from another tab or an external `cordis.patch.yml` edit is refused as `settings/conflict`. After settings commit, the card adopts the returned redacted user subtree and revision before storing the credential, so a failed credential stage retries only that stage. Deletion removes a configured, writable credential only when the profile names the page's derived `<ROUTE>_API_KEY` target, then disables DeepSeek or unsets a user-owned profile; both operations are idempotent. Once loaded, the page subscribes to forwarded `settings/document-updated`, `credentials/reference-updated`, and `llm/adapters-updated` owner events, plus local `connection/reset`, so external edits converge without polling.

### Onboarding coordinator

The Models page and setup dialog share the same model catalog. Web uses the notice text in `src/client/locales.ts` and version in `src/onboarding-copy.ts`. Choosing either setup action or **Continue** acknowledges that version. A loopback browser writes `ui-settings-general.welcomeNoticeVersion` through the shared configuration form before proceeding. A failed write leaves the dialog open for retry. Remote browsers keep the acknowledgement in memory until reload. An earlier version still requires acknowledgement. The dialog never collects credentials.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the settings base, the seams this page joins, and the design rationale.

- [ui-settings](../ui-settings/README.md) — the domain base whose scope and schema services this page builds on.
- [settings](../../settings/README.md) — the durable user-settings seam and its file provider.
- [credentials](../../credentials/README.md) — the credential-reference seam this page writes keys through.
- [llm](../../llm/README.md) — the adapter registry whose providers this page configures.
- [Web config plane](../../../.agents/notes/archived/architecture/2026-07-30-web-config-plane.md) — the hand-written editor's design rationale.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define the editor's field coverage and the page's reach; they are current package constraints, not a settings roadmap.

- **Only the API key and curated fold fields are editable on the card** — the hand-written editor traded schema-generic field coverage for the mockup layout. Retry policy, timeouts, DeepSeek model descriptions, and other advanced fields remain in `cordis.patch.yml`; existing model fields the editor does not show are preserved.
- **Credential cleanup is intentionally narrow** — deleting a row removes the configured, writable credential only when its reference is the exact `<ROUTE>_API_KEY` target this page derives. Custom references, environment credentials, and unidentifiable targets are retained because the row cannot prove ownership of them.
- **Only pi-ai routes can be hand-declared** — the custom-API form writes into `llm-pi-ai`, the one namespace whose profiles describe a whole provider. A `llm-deepseek` route is a composition fact, not something this page can create.
- **The catalog select lists route identifiers** — `moonshotai`, `zai`, and the other pi-ai catalog ids appear as they are, with no product names, aliases, or search. A searchable picker with the custom form as one pinned entry would let the mode switch go; it needs the directory to carry display names first.
- **Interrogation covers OpenAI-compatible and Anthropic Messages endpoints** — OpenAI protocols accept a standard `data` array or an enriched `models` map, while Anthropic uses its native model-listing route; every other protocol reports that it cannot be asked and its models are entered by hand.
- **Undeclared live routes render nowhere** — a route registered without a configurable-provider declaration has no settings address; it stays visible in pickers but not on this page's rows.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. A nav-entry-only section plugin rendering a fixed empty content column — it emits no cordis events and owns no cross-plugin mutable relation.
