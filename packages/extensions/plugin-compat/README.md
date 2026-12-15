---
description: "Read-only local Claude Code and Codex plugin scanning, a persistent global import registry, and per-item consent gating skill, MCP, and hook activation."
kind: "package-reference"
---

# @deepseek-ai/dsh-plugin-compat

English | [中文](README.zh.md)

## Summary

fi imports skills, MCP servers and command hooks from local Codex and Claude Code directories. The scanner reads files without executing them. Importing enables supported skills. Each server or hook requires separate consent. Users can also add standalone MCP servers.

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

### When to choose it

Mount this service to let a person import their own local Claude Code or Codex plugin directories into fi, reusing that plugin's skills, MCP server declarations, and command hooks without hand-authoring an equivalent `dsh-skill-filesystem` root, `dsh-mcp-client` row, or hook config. Skip it when a deployment already owns its skill, MCP, and hook composition directly through the native packages — this package only adds an import path from another tool's local plugin layout.

### Enable the plugin and the commands

The Web profile enables the registry for [Plugins](../../client/ui-plugin-manager/README.md). Both rows start disabled in the base bundle. To enable the registry and its optional commands together, apply this patch.

```yaml
- id: plugin-compat
  name: '@deepseek-ai/dsh-plugin-compat'
  disabled: false
- id: plugin-compat-command
  name: '@deepseek-ai/dsh-plugin-compat/command'
  disabled: false
```

`Config` accepts `home` (defaults to the fi home directory) and the scan bounds `maxFiles`, `maxFileBytes`, `maxTotalBytes`, and `maxEntries`, each a deployment-tunable safety limit on one scan.

### Import and enable a plugin

The optional command plugin manages local imports at global scope.

- `/plugin-import <local plugin directory>` — scans the directory (a `.claude-plugin/plugin.json` or `.codex-plugin/plugin.json` manifest, or Claude's manifest-free `skills/`, `hooks/hooks.json`, `.mcp.json` layout) and records it at global scope. Skills are enabled; MCP servers and hooks are not.
- `/plugin-list` — lists imported plugins, their components, and any diagnostics.
- `/plugin-enable <plugin id> [skill|mcp|hook:<item id>]` / `/plugin-disable ...` — enables or disables a whole plugin or one component.
- `/plugin-remove <plugin id>` — drops the association.

Changes apply when a new agent is created. Workspace overrides for imports remain available through the service. The Plugins page manages global settings.

The registry loads the scanner when a local plugin needs inspection. **Update from disk** checks the plugin’s original path, format and identity. If the files changed, fi retains the plugin ID and data directory, disables every component and clears all workspace component overrides. The plugin switch and workspace-level plugin switches retain their values. An unchanged scan preserves the revision and all approvals.

### Observable success and failures

`/plugin-import` succeeds only when the scan is valid (a required manifest is present and parses, every path stays inside the plugin root, and every discovered MCP server and hook is one of the supported shapes); otherwise it reports the rejection reason and imports nothing. Activation re-scans the plugin root and refuses to mount a plugin whose fingerprint no longer matches what was imported, so an edited or deleted plugin fails closed with an explicit "reimport it" error rather than mounting stale or partial content.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

`src/manifest.ts` is a read-only scanner: it never spawns a process, evaluates a script, or opens an MCP connection. Every file it reads passes a lexical and `realpath` containment check against the plugin root (so a symlink cannot walk it outside the root), and is opened `O_NOFOLLOW`-then-compared-by-inode before counting toward the configured file-count, per-file, aggregate-byte, and directory-entry limits. It parses skill frontmatter, validates MCP `stdio`/HTTP entries against an explicit allowed-field list, and validates the supported command-hook subset, recording every unsupported event, hook type, or field as a diagnostic rather than silently dropping it. The scan result carries a SHA-256 fingerprint over every discovered file's exact bytes.

`PluginCompatService` (`src/index.ts`) owns one versioned JSON document (global plugins, plus workspace-local plugins and overrides) at `<dshHome>/plugin-compat.json`, written through `dsh-atomic-write`'s file lock and atomic rename. Every mutation serializes through one internal queue and carries an optimistic-concurrency revision. `resolveForWorkspace()` (invoked from `agent/created`) re-scans each enabled plugin and requires its fingerprint to still match the imported one before returning it for mounting.

The Host loads the scanner and registry parser on demand. Packaging replaces previous bundles and includes only the public type entry alongside the bundled JavaScript.

`src/runtime.ts` mounts each resolved, enabled, scanner-supported contribution as a child plugin scoped to the composing agent's own `agent.ctx` (so it unwinds with that agent): a skill contribution calls `ctx.skills.register()` directly; an MCP server mounts `dsh-mcp-client` with a translated `StdioConfig`/`StreamableHttpConfig`; hook contributions materialize a private, `0o600` temporary `hooks.json` (cleaned up on disposal) and mount `dsh-hooks-claude-code` or `dsh-hooks-codex` pointed at it — the same native bridges an unmodified deployment already uses.

Each `IntegrationRequest` write checks the registry revision. The returned `IntegrationSettings` exposes the names of saved environment variables and headers. Their values stay in the Host registry file with mode `0600`. Changing the executable, arguments, working directory or URL requires replacing existing values. Each save disables the server for review. `watchMcp` streams `McpConnectionView` rows for profile servers and sessions matching the exact enabled settings, including saved credentials. Rows contain the server name, transport, loading mode, scope, connection state and tool names. A registry change ends the stream.

### Source map

| File | Role |
|---|---|
| [`src/document.ts`](src/document.ts) | Validates saved plugin and server settings when the host reads an existing registry |
| [`src/manifest.ts`](src/manifest.ts) | Bounded, read-only scanner: discovery, containment checks, validation, diagnostics, fingerprint |
| [`src/index.ts`](src/index.ts) | `PluginCompatService`: the persisted document, mutation queue, and `agent/created` activation |
| [`src/runtime.ts`](src/runtime.ts) | Mounts resolved skills, MCP servers, and hooks onto one agent's scoped context |
| [`src/command.ts`](src/command.ts) | `/plugin-import`, `/plugin-list`, `/plugin-enable`, `/plugin-disable`, `/plugin-remove` |
| [`src/types.ts`](src/types.ts) | Public records: `ManagedPlugin`, `ManagedPluginItem`, scope and target types |
| — | No runtime invariant companion is published: the persisted document's `zod` schema and per-activation fingerprint re-check already own every diverging observation this package could report, so a separate companion would only wrap an existing check. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Extensions group](../README.md) — package ownership and subsystem links.
- [Skill provider seam](../../skill/skill/README.md) and [filesystem skill provider](../../skill/skill-filesystem/README.md) — the registry a skill contribution registers on.
- [MCP client bridge](../../mcp/mcp-client/README.md) — the seam a translated MCP server config mounts.
- [Claude Code hook bridge](../../hooks/hooks-claude-code/README.md) and [Codex hook bridge](../../hooks/hooks-codex/README.md) — the bridges a materialized `hooks.json` mounts.
- [Agent Note: Local Claude and Codex plugin compatibility scanning](../../../.agents/notes/implemented/feature/2026-09-25-local-plugin-compatibility-scan.md) — scanner decisions and rejected alternatives.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-skill`, `dsh-mcp-client`, `dsh-hooks-claude-code`, and `dsh-hooks-codex`, which own all model-visible rendering of an enabled contribution.

#### KV Cache effect

No effect until a plugin is imported and a component enabled. Once mounted, an enabled skill, MCP tool, or hook follows the KV-cache behavior already documented by the package that renders it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what this package does not do. They are current package constraints, not a task backlog.

- **Manual MCP servers are global.** Enabled servers start for each new agent. Concurrent tests of the same server and settings revision share a connection. Saving a new revision cancels pending tests. Use the native MCP client configuration for deployment-specific overrides.
- **Local roots only.** Marketplace download and installation stay outside this package; import a plugin that is already present on disk.
- **The fingerprint covers discovered files, not their behavior.** It hashes every manifest, skill, resource, MCP, and hook configuration file the scan discovers, but a hook command's own script, and any dependency it loads at run time, are outside the fingerprint and outside this package's execution-integrity guarantee.
- **Unsupported components stay visible, never active.** A skill field, hook event, hook type, or manifest key the scanner does not recognize is recorded as a diagnostic and cannot be enabled; there is no override.
- **Session-start hook timing follows the native bridge.** An imported `SessionStart` hook can miss the very first request, matching the [Claude](../../hooks/hooks-claude-code/README.md) and [Codex](../../hooks/hooks-codex/README.md) hook bridge contracts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The [plugin manager](../../client/ui-plugin-manager/README.md) owns browser controls. The [MCP client](../../mcp/mcp-client/README.md) owns discovery, tool loading and reconnection.

</details>
