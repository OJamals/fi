---
kind: upgrade-guide
description: "The native subscription adapter leaves output limits to the provider unless the caller or profile sets a cap."
---

# Choose an output limit for native subscriptions

English | [中文](guide.zh.md)

## Change

In v1.0.4, `@fi/llm-subscriptions` used an 8,192-token default for Cline, Kiro, Cursor and native Copilot. An estimated context window could further reduce the limit for Kiro, Cursor and Copilot. These routes now use the provider's limit when both the request and profile omit an output cap. Longer replies can use more of your quota. An explicit request `maxTokens` takes precedence over the profile's `defaultMaxTokens`.

## Migration

1. To use the provider's own limits, leave both settings unset. To retain the old default, set `defaultMaxTokens: 8192` in the `config` of the `fi-subscriptions` entry in your profile's `cordis.patch.yml`. Keep the other configuration fields, including `providers`.
2. Run `fi-cli --profile web --dump-config` for the Web profile, or substitute the affected profile name. Check the `fi-subscriptions` entry for the intended value. Keep the configuration private.
3. Restart the profile and send a message using a connected model. Provider limits still apply.
