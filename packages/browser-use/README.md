---
description: "Browser-use capability packages for selecting and registering one browser backend."
kind: "package-group"
---

# packages/browser-use

English | [中文](README.zh.md)

## Summary

To work in an existing Chrome tab while another tab stays selected, use the [Desktop Chrome connector](../../apps/desktop/README.md#chrome-connector). Desktop registers the `chrome` tool when the extension connects. For deployments that manage their own browser sessions, this group lets one provider supply browser tools at a time.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Choose one provider and mount the shared registration service.

| Package | Role | ctx key |
|---|---|---|
| [`browser-use`](browser-use/README.md) | Exclusive named provider registration | `ctx.browserUse` |

<a id="related-documentation"></a>
## Related documentation

- [Background tabs and form edits](../../apps/desktop/README.md#find-controls-and-check-results) — find controls, verify outcomes and recover from partial edits.
- [Browser use](../../docs/subsystems/browser-use.md) — capability ownership and provider choices.
- [Experimental packages](../experimental/README.md) — Playwright MCP, Chrome DevTools MCP, and Stagehand providers.

<a id="dev-note"></a>
## Dev Note

None.
