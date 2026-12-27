---
description: "Antigravity OAuth, refreshed grants, native Gemini transport, and the fi LLM adapter for maintainers configuring or extending paid Cloud Code inference."
kind: "package-reference"
---

# @fi/llm-antigravity

Antigravity OAuth adapter and Cloud Code transport for fi. Registers the Antigravity sign-in flow on fi's authorization seam and provides the transport that serves Gemini and Claude models through Google's paid Cloud Code endpoint.

## Table of Contents

- [Summary](#summary)
- [What it does](#what-it-does)
- [How it works](#how-it-works)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

`callGeminiChat` applies the Gemini message and SSE codec to a public Gemini `streamGenerateContent` endpoint named by the caller: an HTTPS API root, the model path, `x-goog-api-key`, caller-supplied identity headers, and the bare request without a Cloud Code envelope or session id. It rejects redirects, reads unwrapped and `response`-wrapped events, can replace `thinkingConfig` and add `generationConfig` fields, and returns a non-success upstream reply unchanged for the caller to classify.

<a id="summary"></a>
## Summary

`@fi/llm-antigravity` adds Antigravity OAuth sign-in to fi. Users holding a Google account with Antigravity access can sign in once, and the adapter discovers their Cloud Code project, stores the grant, and routes inference requests through the paid Cloud Code endpoint.

<a id="what-it-does"></a>
## What it does

Live discovery lists only what the account's live catalog returns: every enabled agent model named by the account's default model or agent model groups, plus the utility models the client itself calls (command, search, and commit-message models such as `gemini-3.5-flash-lite`), including newly released ids. Utility lists are filtered to selectable ids, so internal placeholders such as `tab_*` and `-tiered` routers stay hidden. Existing request aliases remain supported; disabled models and unlisted internal catalog keys remain hidden. The static list is only the fallback for a signed-out or unreachable catalog and is never appended to a live one.

- Registers the `fi-antigravity/antigravity` flow on `ctx.authorization`
- Runs the Google PKCE OAuth dance (browser → loopback callback → token exchange → project discovery)
- Stores the grant in fi's credential store under `fi-antigravity/antigravity`
- Owns the `fi-antigravity` settings namespace: one profile per route, dormant until a profile exists
- Mounts an `LlmAdapter` serving those routes through the Cloud Code transport (`streamGenerateContent` with the Antigravity envelope); its model-catalog provider name is the lowercase route id `antigravity`
- Declares the directory entry the Models page's add-provider catalog reads, and answers model discovery for its namespace (live projected catalog when a grant reaches it, static fallback otherwise)
- Rotates near-expiry access tokens through the credentials seam's serialized `modifyRecord`, so concurrent calls never lose a refresh; a grant revoked before the update acquires the record resolves as signed out
- Resolves the Google OAuth client id and secret through the credentials seam per sign-in and refresh, never as a repository literal; sign-in and refresh fail loud, naming both refs, when neither is configured

<a id="how-it-works"></a>
## How it works

Each route profile accepts `displayName` and a `models` array of model ids. An absent array exposes the complete catalog; an empty array hides every model from the picker. Model discovery always returns the complete catalog, so an editor can restore excluded models. These presentation settings do not restrict explicit model resolution or change the subscription account.

The adapter reads `supportsImages` from the account’s catalog for the requested model, including aliases. A value of `true` enables image input for tools such as [Computer Use](../../computer-use/cua/README.md). A value of `false` declares text-only input. If the field is missing or invalid, fi checks the route with a synthetic image before enabling screenshots.

The adapter uses the Cloud Code catalog’s `maxTokens` for the requested model’s context window, including requests through aliases. Model switches and compaction share the picker’s cached catalog. If the catalog has no valid limit, the window remains unknown and fi cannot check whether an existing conversation fits. The separate `maxOutputTokens` field limits the reply.

The OAuth flow authenticates with a Google installed-app OAuth client, a loopback redirect on `127.0.0.1:54545`, and five scopes including `cloud-platform` and `cclog`. The callback listener settles once with either a code and state or an error, and closes on completion, timeout, or cancellation. After exchange it discovers the `cloudaicompanionProject` via `loadCodeAssist`, which becomes the billing project every inference request names.

### OAuth client configuration

The client id and secret are never shipped in this repository: GitHub secret scanning flags a Google installed-app client id and secret pair identically to a leaked credential, and the deployment running this adapter owns which Google OAuth client authenticates it. `resolveAntigravityOAuthClient(ctx, refs?, discovery?)` resolves both through `ctx.credentials.resolve(ref)` when the credentials seam is mounted, or the launch environment otherwise — the same fallback `llm-pi-ai` and `fi-web-search-preferences` use. The refs default to `ANTIGRAVITY_OAUTH_CLIENT_ID` and `ANTIGRAVITY_OAUTH_CLIENT_SECRET`; `FiAntigravityConfig`'s `oauthClientIdRef`/`oauthClientSecretRef` fields (both `Volatile<string>`) let a deployment resolve different ref names live, without a restart. Set the two values as environment variables, in a `.env` file (the fi home directory or the launch directory), or as stored credentials (the web Models page writes them) before signing in.

When neither value resolves, sign-in and refresh fall back to local-install auto-discovery before failing: a bounded scan of known Antigravity CLI/app install locations (`FiAntigravityConfig.oauthClientDiscoveryLocations`, defaulting per platform — `agy` on `PATH`, `~/.local/bin/agy`, the macOS `.app` bundle, Linux share/opt/flatpak/snap paths, and the Windows `Programs`/`Program Files` install directories) for the same installed-app client the Antigravity CLI itself carries. A found candidate is trusted only after its SHA-256 matches one of `FiAntigravityConfig.oauthClientDiscoveryFingerprints` (default: the CLI's known client); a verified pair is persisted into fi's credential store under the configured refs through `ctx.credentials`, so later runs skip the scan entirely. Discovery runs at most once per process concurrently, caches a failed scan for `oauthClientDiscoveryNegativeCacheMs`, skips a candidate file over `oauthClientDiscoveryMaxFileBytes` (both `Volatile`), never executes a scanned file, and logs only paths and outcomes, never a matched value. Installing or launching the Antigravity CLI or app is enough to make sign-in work with no manual configuration; missing both values with no local install found still fails the sign-in attempt and any token refresh loud, naming both refs and every place they can be set. `listModels` and the static catalog keep working signed out regardless.

The transport reads its capture-pinned endpoint, CLI fingerprint version, client, build, and authentication method from `@fi/provider-compat`. It adds the runtime OS and architecture to that fingerprint, wraps Gemini `contents`/`generationConfig` in the Cloud Code envelope (`{project, model, request, userAgent: "antigravity", requestId, requestType: "agent"}`), and POSTs to `v1internal:streamGenerateContent?alt=sse`.

Subscription consumers call `resolveAntigravityGrant(ctx, signal)` from the package root so token refresh remains serialized by the credential store. Native Gemini consumers import `callAntigravityGeminiNative` from `@fi/llm-antigravity/transport`; `action: "generateContent"` returns collected native Gemini JSON, while `streamGenerateContent` returns native SSE. The same transport exports `callAntigravityImageGenerations` and `callAntigravityImageEdits`, which project OpenAI Images request fields into the native Gemini request and return OpenAI Images JSON without a second SSE parser. The transport preserves candidate metadata such as `groundingMetadata`; a web-search provider owns grounding validation and result projection. A native request that puts `googleSearch` beside `functionDeclarations` is refused with HTTP 400 before any fetch: Cloud Code rejects the combination and ignores `toolConfig.includeServerSideToolInvocations`, the flag that would allow it (live on every Gemini model, 2026-11-01). The chat projection declares function tools only, so it never sends Google Search.

Every upstream fetch rejects redirects. Native request, inline-media, response-total, SSE-line, and SSE-frame ceilings are positive-integer call options; omitted native request, inline-media, and response-total ceilings use the captured 20 MiB protocol/security limit, while fi image projection reuses the deployment's validated attachment policy. Cancelling an operation or its stream cancels the upstream reader. The transport omits provider error text, which can echo private input. For HTTP 429 and 503 it reads at most 64 KiB within two seconds and preserves the longest delay from `Retry-After`, Google `RetryInfo` or a quota reset in `ErrorInfo`. The adapter reports this delay as `providerRetryAfterMs`. It reads an HTTP 403 body under the same limits, only to recognize `ErrorInfo` reason `VALIDATION_REQUIRED` from `cloudcode-pa.googleapis.com`.

Chat request validation rejects invalid tool arguments, tool choices, and response formats before projection. Transport entrypoints reject missing or non-SSE bodies before decoding. Tool results carry the name of the preceding function call with the same ID, including calls replayed from native parts. Replay resolves durable images before projection; generated image admission returns attachments in input order.

**Runtime invariant:** No companion is published. The flow's per-attempt PKCE verifier and loopback server are created and torn down inside that attempt's own run; only the committed grant persists.

<a id="model-experience"></a>
## Model Experience

### Provider request through the Cloud Code transport

#### What the model sees

The selected Antigravity model receives one system instruction (`GenerateOptions.system`, otherwise the text of leading `system` history messages), the remaining history projected to Gemini `contents` (assistant tool calls as `functionCall` parts, tool results as `functionResponse`), tool declarations, and sampling fields, wrapped in the Cloud Code envelope naming the user's discovered billing project. Image-generation models request the native `IMAGE` response modality; the chat adapter keeps the normal system instruction and function declarations, which `gemini-3.1-flash-image` accepted in a live adapter-path request. Gemini `generateContent` signatures may belong to reasoning, visible text, image, or function-call parts; `ReplayEnvelope.response.nativeParts` retains compact part order and signature metadata. A generated image is fully admitted through the attachment service before its `ImageBlock` is published. The display attachment contains the normalized raster, while a signed native image part stores its already-validated original bytes as a private durable file reference so replay sends the exact bytes covered by the signature after normalization or a model switch. No image base64 is stored in the replay envelope. User and tool-result image references resolve through the durable attachment service's validated image policy into Gemini inline data under the fixed 20 MiB aggregate ceiling. Durable file references remain structured in the session log but the LLM runtime replaces every occurrence, including nested tool results, with deterministic handle text naming the file, byte size, digest, and read-only saved path before adapter dispatch. The model reads that path with the mounted file tools; arbitrary binary files are not native Antigravity input.

#### Token effect

Provider tokenization governs exact input. Thinking effort maps to the capture-derived budget tables (gemini-3.6 preset budgets, legacy thinking budgets, or `thinkingLevel` for gemini-3 tiered ids).

#### KV Cache effect

Conversion preserves logical request order. The upstream is stateless per request; the envelope's session id is transport metadata and does not change what the model reads. Cached-content tokens, when the upstream reports them, surface as `cacheReadTokens`.

### Provider response

#### What the model sees

Upstream Gemini SSE events become harness reasoning, text, image, tool-call, usage, and finish chunks in native part order; a stream that ends without a finish reason surfaces as an error, never a silently truncated answer. A prompt Gemini refuses (`promptFeedback.blockReason`) and a policy finish reason (`SAFETY`, `RECITATION`, `PROHIBITED_CONTENT`, and the like) both end the turn as a content-filter error finish that names the reason, not as a failed stream; an image request Gemini refuses is HTTP 400 `content_filter`, not a retryable upstream failure. After a finish reason, `[DONE]` closes the returned chat stream and releases the upstream reader. Generated image count and aggregate decoded bytes use the mounted attachment policy, and declared image media types are accepted only after the attachment service decodes and verifies the raster.

#### Token effect

Generated content affects later inputs only after the loop records it. Usage maps prompt/candidate/thought counts to disjoint input/output fields with cached input reported separately.

#### KV Cache effect

Recorded response content appends to the next request and does not invalidate its earlier reusable prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The OAuth flow requires access to the displayed browser URL and its loopback callback on `127.0.0.1:54545`; it has no manual code-entry path.
- Native Gemini transport returns provider JSON and metadata; the consuming web-search package owns grounding requirements, citations, and user-facing projection.
- Cloud Code runs Google Search only as its own request, so fi never combines it with function declarations. A model-side search loop (a `google_search` function answered by a search-only request) is not implemented because no fi surface needs search and functions in one generation.
- Each route uses one grant and checks no quota in advance. On HTTP 429, chat reports `QUOTA` when Google’s `ErrorInfo` names `QUOTA_EXHAUSTED`. Otherwise it reports `RATE_LIMIT` for [bounded retries](../../llm/llm-retry/README.md) on the same model. When Google supplies neither a quota reason nor a delay, the message reports the HTTP refusal and missing retry time. Normal retries stop when the provider asks for a longer wait than the policy permits. Cloud Code’s `countTokens` is unavailable because the LLM service has no provider token-count hook.
- When Google requires account verification, chat fails with `fi-antigravity/verification-required` and is not retried. Open the Google Antigravity app with the same account, complete the verification, then select **Sign in again** for Antigravity in **Settings → Models**. fi does not show Google’s verification link, because it identifies the account and the Session log would keep it. Model discovery can still succeed for such an account. Every other HTTP 403 reports `fi-antigravity/upstream`. Subscription search and image generation report either refusal only as HTTP 403.
- Antigravity compatibility metadata remains capture-pinned. `@fi/provider-compat` owns the endpoint and CLI fingerprint fields; updating that generated record requires new capture evidence.
- Stealth is minimal: the UA string and `ideType: "ANTIGRAVITY"` in discovery are the only identity claims, both capture-derived.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
