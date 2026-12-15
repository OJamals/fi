---
kind: upgrade-guide
description: "Custom DeepSeek gateways require an explicit hostname allowlist to receive session logs."
---

# DeepSeek session logs on custom gateways

English | [中文](guide.zh.md)

## Change

If you enabled the legacy DeepSeek adapter, its session-log extension previously sent pending events to any configured Messages endpoint. By default only `deepseek.com` and its subdomains can now receive those events. Model requests still reach your configured gateway. This change leaves pi-ai and subscription routes unchanged.

## Migration

1. Leave `FI_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS` unset to keep session logs off custom gateways. If a trusted gateway needs the full session history, set this variable in the process environment that launches fi. List exact hostnames separated by semicolons, for example `gateway.example.org;gateway.example.net`. Omit schemes, ports and paths. Values in `.env` files have no effect.
2. Restart fi. Check its startup warning for the hosts you authorized. The `session-log-deepseek` plugin must also be enabled for uploads.
3. Use a new test conversation with no sensitive content. Confirm that only authorized destinations receive the `dsh_session_log` field in Messages requests.
