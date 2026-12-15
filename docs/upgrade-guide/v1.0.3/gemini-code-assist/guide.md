---
kind: upgrade-guide
description: "The gemini-cli subscription route and Gemini Code Assist sign-in are no longer available in fi."
---

# Replace the Gemini Code Assist route

English | [中文](guide.zh.md)

## Change

fi has removed the `gemini-cli` subscription route, including sign-in, discovery and inference. [Google ended consumer access](https://docs.cloud.google.com/gemini/docs/release-notes) and [closed new subscription sales](https://docs.cloud.google.com/gemini/docs/codeassist/sunset). Some existing contracts remain active with Google. This change also affects those users in fi. Antigravity, the Gemini API and Google Cloud’s `google-vertex` route remain separate.

## Migration

1. In Settings → Models, connect an eligible alternative and select it in any chat that used Code Assist. Changing providers can change billing. fi leaves existing credentials and session history untouched.
2. In any custom profile or settings patch for `@fi/llm-subscriptions`, remove `providers.gemini-cli`, `geminiProjectId`, `geminiClientId`, `geminiClientSecret` and `geminiCallbackPort`. Replace any default model or automation targeting `gemini-cli`. Remove custom authorization mappings for `fi-subscriptions/gemini-cli`.
3. Restart fi and confirm the replacement model appears in the picker. Send a short prompt and check the selected provider. If you no longer need the old authorization, revoke it in your Google account.
