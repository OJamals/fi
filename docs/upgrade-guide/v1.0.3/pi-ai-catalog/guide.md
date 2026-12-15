---
kind: upgrade-guide
description: "The pi-ai 1.10.0 catalog removes older model IDs, changes some request limits and defaults private Chat Completions gateways to the system role."
---

# Review pi-ai models and gateway settings

English | [中文](guide.zh.md)

## Change

fi now uses pi-ai 1.10.0. Compared with 1.4.0, the bundled catalog for providers fi can load removes 316 chat entries and adds 406. For example, Anthropic removes both Claude Sonnet 4.5 IDs. OpenAI removes `gpt-4.1-nano`, `gpt-5-chat-latest`, `o1` and others. Live subscription discovery and custom routes can still offer models missing from the bundled catalog. A removed entry loses its inherited defaults. Stale overrides can prevent a model from resolving.

Some retained entries have smaller context windows, lower output limits or fewer reasoning levels. OpenRouter's four `~anthropic/claude-*-latest` aliases now use Anthropic Messages. Custom Chat Completions gateways send the system prompt as `system` by default, including on reasoning models. Gateways that require `developer` need an explicit setting.

## Migration

1. Open Settings → Models. Review provider diagnostics, session selections, presets and your default subagent model. Choose an available replacement for each missing ID. fi keeps the original session history.
2. Check `providers.<provider>.models` and `modelOverrides` in your profile and `cordis.patch.yml`. Remove stale overrides. If your endpoint still serves an unlisted model, declare its protocol, address, limits and capabilities using the [provider configuration guide](../../../../packages/llm/llm-pi-ai/README.md).
3. Review explicit output caps and reasoning levels. On a reasoning gateway that requires the developer role, set `compat.supportsDeveloperRole: true` on the route or model.
4. Restart the profile, confirm the affected models appear without diagnostics and send a short prompt on each changed route.
