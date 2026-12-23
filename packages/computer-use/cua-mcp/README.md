---
description: "Connect a local MCP client to fi's native Computer Use tool over stdio with per-session application consent."
kind: "package-bundle"
---

# `@deepseek-ai/dsh-cua-mcp`

## Summary

The `cua-mcp` profile lets one local MCP client inspect applications and operate approved windows on macOS or Windows. The client supplies the model and presents consent requests. The profile runs an in-memory Agent with fi's native Computer Use tool. It exposes no shell, arbitrary code execution or sandbox controls.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Launch `fi-cli --profile cua-mcp` from a trusted MCP client with stdio and form elicitation enabled. In a built checkout, use `node` as the command and insert the absolute path to `apps/cli/lib/bin.js` before `--profile`. For a client that reads an `mcpServers` object, use this entry.

```json
{
  "mcpServers": {
    "fi-desktop": {
      "command": "fi-cli",
      "args": ["--profile", "cua-mcp"]
    }
  }
}
```

Call `cua_get_api_reference` with `{}` for the current schema. To select an application, pass `{"method":"getApp","params":{"selector":"Notes"},"observe":"windows"}` to `cua_execute`. Select **Allow for this session** in the client only if that application should be accessible. Declining, cancelling or missing elicitation denies access. System-wide input is disabled by default. OS permissions still apply.

Use the returned `appHandle` and `windowId` for a `getState` call. Use the latest snapshot and element IDs for an action and verify its result. Where available, `sequence` sends a bounded series of keyboard steps to a single target. Inspect partial results before deciding what remains to do.

Call `cua_reset` with `{}` between tasks. It cancels active and queued work, disposes the Agent and starts a fresh session. Select the application and obtain consent again. Reset cannot undo dispatched input. Closing stdin ends the server.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

[The profile](cordis.patch.yml) composes the Agent, tool registry, approval questions, storage and native provider without a model adapter. [The frontend](src/index.ts) opens stdio after startup. [The server](src/server.ts) serializes operations, forwards session-only approval choices and resolves the Agent's visible `cua` registration for every call. Each connection and reset gets a distinct session ID. Screenshot attachments and provider permission records use `$FI_HOME/cua-mcp`. Reset invalidates session access and leaves files in place.

No runtime invariant companion is published because the server derives the tool listing from the same scoped registration it executes and keeps no separate capability registry.

-----

<a id="further-exploration"></a>
## Further Exploration

- [Native Computer Use](../cua/README.md) covers platform permissions, keyboard sequences, verification and capture.
- [fi-cli](../../../apps/cli/README.md) covers profile initialization and trusted configuration overlays.

-----

<a id="model-experience"></a>
## Model Experience

### MCP desktop operations

#### What the model sees

The client receives `cua_get_api_reference`, `cua_execute` and `cua_reset`. The reference and the execution schema reflect the current native provider. Text results preserve fi's rendering. Screenshots include an inline image with matching pixel dimensions.

#### Token effect

The server sends the full reference only on request. The client controls whether text results and inline images enter a model request.

#### KV Cache effect

Operation declarations remain stable while the provider and permissions are unchanged. The client manages model caching.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Without a supported provider, discovery omits `cua_execute` and the reference reports the missing provider.
- Approval requires an MCP connection that supports server-initiated form elicitation. The client is responsible for displaying that form to a human. Use a separate `FI_HOME` for clients with different trust requirements.

<a id="dev-note"></a>
### Dev Note

The [stdio test](tests/stdio.e2e.ts) uses a synthetic desktop and a private home. The [server tests](tests/server.spec.ts) cover authorization, cancellation, isolation and reset ordering.
