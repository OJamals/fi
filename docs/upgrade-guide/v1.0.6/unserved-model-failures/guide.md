---
kind: upgrade-guide
description: "Requests for a model the provider does not serve now fail with MODEL_NOT_FOUND, and model lists omit that model."
---

# Handle `MODEL_NOT_FOUND` for models a provider does not serve

## Change

In fi 1.0.6, a request for a model that the provider does not serve usually failed with `INVALID_REQUEST`, `PI_AI_ERROR` or another code chosen by the adapter. The model stayed in every model list.

fi now reports `MODEL_NOT_FOUND` when a provider answers 400, 403, 404 or 422 and identifies the requested model as unknown. The provider's message and HTTP status are unchanged. The code appears in `turn/end` and `assistant/attempt` Session events, which SDK clients also receive, and in headless output.

After such an answer, model lists omit the model for 24 hours, until a call to it succeeds, or until its provider route is registered again. Restarting fi also clears the omission. Saved model lists do not change, and a request that names the model explicitly is still sent.

This affects scripts and SDK clients that compare failure codes, and clients that expect every configured model in a model list.

## Migration

1. Where a script or client treats `INVALID_REQUEST` or `PI_AI_ERROR` as an unknown model, compare with `MODEL_NOT_FOUND` instead. Sessions recorded by earlier releases keep their original codes.
2. To change how long lists omit a rejected model, set `modelRejectionTtlMs` in milliseconds on the `@deepseek-ai/dsh-llm` entry of the profile's `cordis.patch.yml`.
3. Delete retired models from saved lists in Settings → Models, and check the default model, presets and subagent model for them.
4. To confirm the change, request a model ID the provider does not serve. The turn fails with `MODEL_NOT_FOUND`.
