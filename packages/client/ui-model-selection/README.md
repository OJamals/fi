---
description: "Model selection for the Web GUI: the /model popup and the composer model seat over one per-session provider-grouped directory; for users and maintainers of model routing."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-model-selection

English | [中文](README.zh.md)

Desktop product events use the optional [product analytics service](../product-analytics/README.md); ordinary Web interactions are excluded.

## Summary

The Web GUI lets users switch the model and reasoning effort for an existing session through either the `/model` popup or the composer's model control. Both surfaces present the same provider-grouped choices, and the selected model determines the available effort names and default. A complete selection applies to the next request; a running step keeps the model and effort it started with. If the selected model is unavailable, the composer stays disabled until the user selects an available model or that exact model becomes available again.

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

DeepSeek account and API-key routes appear as separate provider groups.

When no model is selected or the saved selection is absent from the catalog, the composer shows “Select model” in regular weight and hides the reasoning effort caption. Clicking it opens the model list directly; Escape and Shift+Tab close it. An empty catalog displays “No models available.”

Mount this plugin alongside `ui-conversation` and the commands package. The Reasoning level row shows the current value. Click it or press Tab from the open menu’s trigger to open a selector focused on that value. Up and Down move through the choices. Enter or Tab confirms a choice. Back or Left returns to the reasoning row. Escape and `Shift+Tab` return from a list to its row or close the root menu. Choose Model to browse the directory. The `/model` command opens the directory in a popup. The composer shows the catalog name while the selected model is available. Removing a model or provider, including account sign-out, preserves the stored provider, model, and reasoning effort without displaying their IDs. Restoring the catalog entry restores its name and effort caption.

Mouse selection uses native browser clicks, including their cancellation behavior; a press alone never selects. Opening the root menu focuses its trigger, and clicking the trigger again closes the menu and returns focus there. Root rows show the shared hover fill and an inset keyboard focus ring. Selecting a model or effort returns focus to the trigger without a focus ring; leaving the trigger or reopening the menu restores its normal focus indication. While a selection from either entry is pending, focus stays on the trigger, the trigger shows a spinner in place of its chevron, and each row whose value the selection carries shows one in place of its check; a rejected selection leaves the menu open. Tab returns to model search with the current model highlighted when search is shown, otherwise to the current row.

### Model and effort

Open the composer's model menu and choose **Chat settings**. Save literal model instructions, a temperature from 0 to 2 or a positive output-token limit. Empty fields use defaults. Changes apply to subsequent requests in this chat across model switches. Providers can reject or ignore unsupported values. **Reset to defaults** clears the draft and **Save** commits it.

Models stay grouped by provider, with provider ids in stable neutral order. Opening the composer’s Model list expands the active provider and scrolls the selected model into view. A light background and a checkmark follow the selection, including in search results. Other providers start collapsed, even if they offer the same model. With no available selection, all providers start expanded. Clicking a provider heading toggles its models without changing the selection. Provider identities, model names, and routable model ids match without case or whitespace sensitivity. Exact model matches precede fuzzy display-name matches; fuzzy matching preserves internal word spacing and updates when that spacing changes. Matching a provider reveals its models in catalog order. Search reveals matching models without changing the saved provider expansion, so clearing it restores the browsing state. Navigation chevrons use `--dsw-alias-menu-icon`. The `/model` popup shows provider names and catalog descriptions; it localizes the two built-in DeepSeek descriptions and leaves external provider descriptions verbatim. The popup applies the selected model's default effort; the composer can then choose any advertised effort. The menu hides the controls when the adapter supplies no reasoning levels.

The composer replaces the model and effort text with the Models icon when the expanded controls cannot share one line, and restores the text when space permits. The full selection remains available in the trigger's accessible name, tooltip, and menu. The trigger retains its compact appearance with a 40px pointer target, or 44px for coarse pointers; menu rows use the same minimum heights.

Installed client plugins can register provider route ids through `ctx.modelSubscriptions` for a labeled Subscriptions section at the bottom of the composer Model pane. Regular and subscription providers each retain neutral id order within their section. The section appears only when at least one registered provider has visible models; search and model selection use the same ids and behavior as other groups. Registrations are disposable and update an open picker; blank or duplicate ids are rejected at registration. The `/model` popup uses the same neutral provider order.

### Unroutable sessions

Active windows share one catalog per Host connection and refresh it every five minutes by default. Hidden or offline windows catch up on return, including after a failed initial load. Changes received in the same event turn share one refresh. A catalog containing provider failures is reloaded on the next explicit read, including Retry; concurrent reads share one request and retain usable groups while loading.

A removed provider or model blocks prompt admission with `session/model-unavailable`; the user must choose an available model. A transport error preserves the previous selection and groups. A successful reply replaces the groups with the currently available routes, even if one provider failed. A Host reset clears that display. Sign-out hides the account provider from the picker while preserving the saved provider/model ID and reasoning effort. Signing in restores the catalog name when that model is available again. Existing session logs remain unchanged.

### Selection failures

When another writer owns the Session, model-selection failures tell the user to quit other running fi instances and retry.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

Menus use the shared `MenuSurface` material, including the macOS backing for background blur; custom content follows the [menu rules](../../../docs/web-styling.md#component-rules).

<details>
<summary>Implementation internals — click to expand</summary>

The composer `ModelSelect` and `/model` option builder share [provider ordering](src/client/provider-order.ts), while both searches use `rankByName` within each provider. The command supplies optional groups and `searchMode: 'fuzzy-label'` through the [popupSelect API](../ui-commands/README.md#use-this-package); both entries use `MenuGroup` and rebuild its sticky observer when the rendered groups change. The command popup fills the composer overlay, while the button retains its compact menu.

Two entries over ONE per-session directory owned by `ModelDirectoryResolver` (`ctx.modelDirectories`): the `/model` popupSelect contribution (registered through `ctx.commandUi`) and the composer's named `conversation.input.model` seat both load the session's available directory through `session.models` and submit through `session.selectModel` via the same `ModelDirectory` instance, so a switch made in either entry is what the other shows next. Directory loads and selections share a generation counter so an older response never overwrites a newer one. The directory publishes the latest submitted selection as `pending` until it settles or a connection reset invalidates it; a connection reset drops every resident projection and repulls the Host-restored selection before display. Directories are per-session, resolved lazily, and disposed with the session scope; addressed subagent sessions expose neither entry. Every resident directory refetches directly on forwarded `llm/adapters-updated`, `settings/document-updated`, and credential update events.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the model surface is not enough. They move from the browser surfaces to the command popup shell and the selection contract.

- [ui-commands](../ui-commands/README.md) — the popupSelect shell the `/model` contribution registers into.
- [ui-conversation](../ui-conversation/README.md) — declares the composer's `conversation.input.model` seat.
- [dsh-agent-default-model](../../core/agent-default-model/README.md) — the default-model service for sessions that never choose.
- [Client package map](../README.md) — adjacent browser UI packages.
- [Agent Note: Subscription providers in the composer model picker](../../../.agents/notes/implemented/feature/2026-09-15-subscription-model-picker-section.md) — grouping ownership and preserved routing semantics.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the `session.selectModel` selection both entries submit: the Host snapshots the complete `ModelSelection` at the next prompt-assembly boundary and owns the model-visible effect, while a running step keeps its assembled selection.

#### KV Cache effect

Switching the route can reduce or invalidate provider-side cache reuse for subsequent requests; the prompt prefix itself is untouched.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define the current model surface. They are current package constraints, not a general model-router comparison or a task backlog.

- **No create-time or addressed-subagent selection** — both entries require an existing ordinary session's Agent; there is no draft-phase model choice to fold into session creation, and subagent continuation deliberately exposes no independent model-selection contract.
- **Directory names are presentation-only** — selection and persistence use provider/model/effort ids; a provider whose catalog or exact-model metadata lookup fails lists as an unselectable failure row until reload.
- **No arbitrary effort input** — the composer offers only the exact model's adapter-advertised levels; it hides the controls when the adapter supplies no reasoning levels.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. The plugin registers a single command contribution, and the HMR-safety spec proves that the registration is disposed correctly. The plugin emits no Cordis events and owns no cross-plugin mutable state.
