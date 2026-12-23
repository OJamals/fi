---
description: "Computer-use capability packages for selecting and registering one desktop provider."
kind: "package-group"
---

# packages/computer-use

English | [中文](README.zh.md)

## Summary

Use [native Computer Use](cua/README.md) to operate approved macOS or Windows apps from fi. A local MCP client can use the same native operations through the [standalone profile](cua-mcp/README.md). For [background Chrome tabs](../../apps/desktop/README.md#chrome-connector), you can leave native Computer Use off.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Mount the shared registration service with one provider. Each provider defines its own operations and platform requirements.

| Package | Role | ctx key |
|---|---|---|
| [`cua`](cua/README.md) | Native application consent, access and input | `ctx.cuaAccess` |
| [`cua-mcp`](cua-mcp/README.md) | Standalone fi-cli MCP stdio profile for approved native operations | — |
| [`computer-use`](computer-use/README.md) | Exclusive named provider registration | `ctx.computerUse` |

<a id="related-documentation"></a>
## Related documentation

- [Computer use](../../docs/subsystems/computer-use.md) — capability ownership and provider choices.
- [Experimental packages](../experimental/README.md) — Cua Driver MCP and native providers.

<a id="dev-note"></a>
## Dev Note

None.
