---
description: "Native Cursor, Kiro, and Cline Free/Pass authorization and inference."
kind: "package-reference"
---

# @fi/llm-subscriptions

English | [中文](README.zh.md)

## Summary

This private plugin connects FI to Cursor, Kiro, and Cline Free/Pass using their native account protocols. Settings → Models offers the authorization flows; successful sign-in creates the matching provider route. GitHub Copilot retains pi-ai device login and token refresh; this plugin supplies its live chat catalog and inference.

## Table of Contents

- [Authorization and configuration](#authorization-and-configuration)
- [Protocol sources](#protocol-sources)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## Authorization and configuration

Copilot credentials remain at `llm-pi-ai/github-copilot`. Other credentials belong to `fi-subscriptions/cursor`, `fi-subscriptions/kiro`, and `fi-subscriptions/cline`. Cursor uses browser approval with PKCE polling and refreshes its access token through Cursor's OAuth grant five minutes before expiry; a grant without a refresh token, or one Cursor revokes, requires sign-in again. Kiro uses AWS device approval and serialized OIDC refresh. Cline accepts an account API key from its Free/Pass account page and validates it against the model catalog. Cancellation preserves existing credentials. FI does not import another application's credentials or run a proxy process.

`providers` supports `copilot`, `cursor`, `kiro` and `cline`. fi ignores the [retired Code Assist route](../../../docs/upgrade-guide/v1.0.3/gemini-code-assist/guide.md) in saved profiles. The native `copilot` route is separate from pi-ai's `github-copilot` catalog entry; both use the existing GitHub OAuth record. Each profile accepts `displayName` and selected `models`; omission exposes all advertised models and an empty array hides picker models. Discovery ignores picker selection. `kiroRegion` selects AWS endpoints.

`streamIdleTimeoutMs` limits how long fi waits for the next stream event. Each event resets the wait, so an active reply may last longer than the interval. `requestTimeoutMs`, `authTimeoutMs`, `pollIntervalMs` and `refreshMarginMs` govern request deadlines and authorization. `defaultContextWindow` estimates context capacity for planning. The optional `defaultMaxTokens` sets a per-request output limit when the caller omits `maxTokens`. Prepared calls capture one account and configuration generation. Redirects are rejected on authenticated endpoints. Removing sign-in deletes FI's local credential; provider-side revocation remains separate.

Failed requests retain the HTTP status and request id when available. The retry policy reads `Retry-After-Ms` before `Retry-After`, so a reset beyond the policy's maximum delay is not retried. Kiro `MONTHLY_REQUEST_COUNT` (429 or 402) and Copilot quota failures (402 or a quota error code) become a 429 whose delay is the real reset: the exhausted quota window, then the account's reset date, then the next UTC month. Copilot hides models whose policy is `disabled`; `model_picker_enabled` is ignored because Free accounts report it false for every model.

Kiro discovery follows every `nextToken` page within one `requestTimeoutMs` deadline, preserving the account and profile and deduplicating model ids. Invalid pages or repeated tokens fail discovery instead of returning a partial catalog.

The model picker fetches each provider catalog once per refresh. Per-model metadata uses configured capacities without more credential or catalog requests. Preparing a generation still validates the selected model against the current account catalog.

## Protocol sources

Native protocols were adapted from the local auth2api repository at `a269c56`. Cursor and Kiro wire work follows decolua/9router, and Cursor browser authorization follows kaitranntt/CLIProxyAPIPlus. Cursor token refresh follows the PaceBar provider notes and eisbaw/cursor_api_demo, as cited by auth2api; Kiro client identity follows the Kiro update feed and kaitranntt/CLIProxyAPIPlus; Copilot client identity follows the microsoft/vscode 1.150.0 release. Cursor uses HTTP/2 Connect protobuf; Kiro uses CRC-checked AWS event streams; Cline uses OpenAI-compatible chat with the running fi version in both client headers. [NOTICE](NOTICE.md) retains component attribution and distribution restrictions.

The presented client builds are protocol constants: Cursor 3.34.23, Kiro 1.7.25, and VS Code 1.150.0 with Copilot Chat 0.78.0. Copilot, Kiro, and Cursor derive their session and machine identifiers from the signed-in account.

Cline and native Copilot receive the requested output limit or the configured default. Cursor and Kiro enforce that limit locally. Without either setting, all four routes leave output length to the provider. The fallback context estimate cannot cut off a reply during reasoning or reduce an explicit limit. See [how to retain the previous cap](../../../docs/upgrade-guide/v1.0.4/subscription-output/guide.md).

## Model Experience

### Subscription requests

#### What the model sees

Models receive the recorded `GenerateOptions.system` prompt, conversation, and declared function tools. Kiro Claude and `auto` models accept a reasoning effort, which Kiro receives as a thinking budget (1,024 tokens for minimal to 32,000 for xhigh and max); their reasoning returns as reasoning blocks. Native Cursor protocol handshakes advertise those tools; native shell requests are declined rather than executed outside FI. Tool results replay through the normal session transcript. No authorization token enters model input. All four routes forward inline base64 images. Cline uses the account’s `supportsImages` flag when present. Otherwise fi checks `architecture.input_modalities` in Cline’s public catalog by exact ID or a unique model ID after the provider prefix. Missing or ambiguous metadata leaves image support unknown. The public catalog can be cached for its advertised lifetime. Each request still checks the account’s Free and Pass recommendations. Copilot reports `capabilities.supports.vision` and Kiro reports `supportedInputTypes`. When a route lacks an unambiguous declaration, including Cursor models listed by ID alone, fi checks the model with a synthetic PNG and caches the result. The four routes accept PNG, JPEG, GIF, and WebP, and Kiro also accepts `image/jpg`. Each image is limited to 20 MiB decoded. Cursor accepts at most 10 images and 16 MiB of decoded image data per request. When the retained history exceeds either Cursor limit, the call fails with `IMAGE_OFFLOAD_REQUIRED` and names how many of the oldest images must be offloaded. A user or tool-result image whose media type the route does not accept, such as HEIC on Cursor, is replaced in the request by the text `[image omitted: <media type> is not supported by <provider>]`. Images sent to a model without image input, or without the durable attachment service, fail with `UNSUPPORTED_CONTENT` before any request. A request that still carries a remote or non-base64 image URL, an unsupported media type, or an image set over a limit returns an HTTP 400 `unsupported_media_for_provider` response with a readable message instead of reaching the upstream. Documents are not forwarded.

#### Token effect

Cursor serializes recorded history when starting a native run, then sends text tool results as native MCP results on the same stream. A tool result that carries images replays as a following user turn, so Cursor starts a new Run for it and closes the suspended Run. Cursor and Kiro enforce output limits with a local BPE budget covering text, reasoning, and complete tool calls, because neither protocol has an output-limit field; this is not the provider's billing tokenizer. The offline `o200k_base` tokenizer is bundled as a private lazy-loaded chunk with its MIT license; uncapped calls and other providers do not load it. Other transports forward output limits. Provider usage is retained when available: Cursor's turn totals with cache and reasoning detail, and Kiro's token usage and credits.

#### KV Cache effect

Conversation order follows pi-ai replay conversion. Cline inference sends the durable session id as its documented `X-Task-ID` tracking header; direct calls without a session omit it. Cursor retains a native stream only while tool results are pending, bounded by `streamIdleTimeoutMs`. The parallel calls of one step return together and are answered together, in any order. Continuations require the same account, model, tools, and preceding transcript; each pending call is consumed once. One HTTP/2 session per account carries that account's runs; it is never shared between accounts and closes with the plugin. Expired or mismatched continuations fail rather than repeat tools. Plugin disposal closes retained streams. No server checkpoint survives restart. Account headers and protocol handshakes do not add session messages.

## Known Limitations and Deferred Work

- Only function tools are exposed. No route forwards documents. Stop overrides are unsupported, and reasoning effort is accepted only by Kiro Claude and `auto` models; Cursor also rejects sampling controls its protocol cannot represent, and Kiro accepts `temperature` and `top_p` without effect. Catalog presence does not guarantee quota or entitlement. Copilot lists chat-completions models only. Pending Cursor results cannot resume after restart or expiry. Cline models restricted to Cline product surfaces remain unavailable to external clients.

**Runtime invariant:** No companion is published. Credentials serialize their own mutations, and prepared requests retain their captured account without an independently maintained identity mirror.

### Dev Note

None.
