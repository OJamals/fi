---
kind: upgrade-guide
description: "The pi-ai 1.11.0 catalog removes 57 bundled model IDs and changes the limits of 50 others."
---

# Review bundled models after the pi-ai 1.11.0 update

## Change

fi 1.0.6 used pi-ai 1.10.0. fi now uses pi-ai 1.11.0. Its bundled catalog adds 116 chat entries, including `claude-opus-5-6` and `claude-sonnet-5-6` on the `anthropic` route, and removes 57.

Removed entries include:

- `openai`: `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `gpt-5-pro`, `o3` and `o3-pro`. The `azure` route loses the same models.
- `github-copilot`: `mai-code-1.1-flash`.
- `zai`: `glm-4.7`, `glm-5-turbo`, `glm-5.2`, `glm-5.2-highspeed` and `glm-5.3-highspeed`.
- Entries on `cloudflare-ai-gateway`, `huggingface`, `meta`, `nvidia`, `opencode`, `opencode-go`, `openrouter`, `together` and `vercel-ai-gateway`.

Another 50 entries have different context windows or output limits, and 30 of them are smaller. Most are on `openrouter` and `baseten`. Live discovery and declared models can still offer an ID that the bundled catalog no longer lists, but the ID loses its bundled defaults.

## Migration

1. Open Settings → Models and look for provider diagnostics. Check `providers.<provider>.models` and `modelOverrides` in the profile's `cordis.patch.yml`. Replace or remove each ID the catalog no longer lists.
2. If your endpoint still serves a removed model, declare its protocol, address, limits and capabilities using the [provider configuration guide](../../../../packages/llm/llm-pi-ai/README.md).
3. Check the default model, presets and subagent model for removed IDs.
4. Restart the profile. Confirm that the affected routes list their models without diagnostics, then send a short prompt on each changed route.
