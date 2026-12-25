---
description: "Browse and install Claude and Codex plugins, inspect what they contain and manage their skills, MCP tools and command hooks in fi."
kind: "package-reference"
---

# @deepseek-ai/dsh-plugin-compat

## Summary

Browse Claude, Codex and fi plugins, or install a Claude or Codex plugin from a GitHub marketplace or a local directory. fi scans the files without running the plugin and enables supported skills. Review each MCP server and command hook before enabling it. You can also add standalone MCP servers.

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

Use this service to add compatible plugins to fi. In **Plugins → Plugin directory**, open a plugin to see its skills, prompts, agents, MCP servers and hooks before you install it. Use **Repositories** to add a trusted public GitHub marketplace. Removing a repository leaves installed plugins available. Removing a plugin drops its association and leaves its files on disk.

Use **Settings → Hooks** to review each command, its matcher and timeout. Only enable commands you trust. They run in the session workspace and can read prompt and tool data. The registry stores custom commands alongside plugin approvals. Editing a custom command clears its approval. Pausing hooks preserves those approvals and leaves skills and MCP servers available. Removing an imported hook clears its registry entry and workspace overrides. Other components and plugin files stay intact. Updating a changed plugin can import the hook again with approval cleared.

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

`home` selects the registry directory and defaults to the fi home directory. `maxFiles`, `maxFileBytes`, `maxTotalBytes` and `maxEntries` bound each scan. `maxArchiveBytes` limits both compressed and expanded downloads. `repositoryTimeoutMs` and `oauthTimeoutMs` limit downloads and interactive sign-in respectively.

`directory` sets the catalog addresses and limits of the plugin directory. Point `claudeRepository`, `claudeInstallsUrl`, `codexRepository`, `npmRegistry` and `npmFiles` at other sources when a deployment needs them. `npmEntries` sets how many npm packages are listed, `ttlMs` how long a catalog is reused, `requests` how many downloads run at once, `maxImageBytes` the largest plugin image and `maxTextChars` the total Markdown shown for one plugin. The [config catalog](../../../docs/config-catalog.md#deepseek-aidsh-plugin-compat) lists the defaults.

### Import and enable a plugin

The optional command plugin manages local imports at global scope.

- `/plugin-import <local plugin directory>` — scans the directory (a `.claude-plugin/plugin.json` or `.codex-plugin/plugin.json` manifest, or Claude's manifest-free `skills/`, `hooks/hooks.json`, `.mcp.json` layout) and records it at global scope. Skills are enabled; MCP servers and hooks are not.
- `/plugin-list` — lists imported plugins, their components, and any diagnostics.
- `/plugin-enable <plugin id> [skill|mcp|hook:<item id>]` / `/plugin-disable ...` — enables or disables a whole plugin or one component.
- `/plugin-remove <plugin id>` — drops the association.

Changes apply to new sessions. The Plugins page manages global settings. Removing a plugin server preserves its sibling components. The host keeps environment values, HTTP headers and OAuth access tokens in its private registry. A server can request OAuth through its declaration or a Bearer challenge during a connection test. Sign in again when the token expires.

In Automatic Cordis on Web and Desktop, ask the agent to add, enable, disable or remove a standalone MCP server. Each change requires approval. Adding a server saves it disabled so you can review it before enabling it. Open a new chat or reopen a session after the change. Use **Settings → MCP servers** for connection tests, credentials and OAuth sign-in.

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

`src/directory.ts` reads three publisher catalogs and returns each as a `PluginDirectory`. Claude entries are ordered by the install counts Anthropic publishes, npm packages tagged `dsh-plugin` by their downloads in the last month, and Codex entries by OpenAI's own order because OpenAI publishes no counts. A catalog is reused for `ttlMs`. When a read fails, the page receives the previous copy marked `stale`, or the short list shipped with fi marked `starter`. The Host downloads images from GitHub and npm and sends each as a `DirectoryImage` data URL, so the browser never contacts those hosts.

A directory request names only a `DirectorySource` and an entry. The Host takes the download location from its own copy of the catalog and accepts a directory of the catalog's repository or a GitHub repository pinned to a full commit. `contents()` accepts a `PluginContentsTarget`, which is an installed plugin or a listed entry, and returns `PluginContents`. It describes a listed entry from a temporary copy and deletes that copy. The `add` request carries the fingerprint of the copy the person reviewed, and the Host refuses to install different content. `src/contents.ts` reads prompts and agents in a separate pass that the activation fingerprint does not cover. Only the names of environment variables and headers leave the Host.

The Host loads the scanner and registry parser on demand. Packaging replaces previous bundles and includes only the public type entry alongside the bundled JavaScript.

`src/runtime.ts` mounts each resolved, enabled, scanner-supported contribution as a child plugin scoped to the composing agent's own `agent.ctx` (so it unwinds with that agent): a skill contribution calls `ctx.skills.register()` directly; an MCP server mounts `dsh-mcp-client` with a translated `StdioConfig`/`StreamableHttpConfig`; hook contributions materialize a private, `0o600` temporary `hooks.json` (cleaned up on disposal) and mount `dsh-hooks-claude-code` or `dsh-hooks-codex` pointed at it — the same native bridges an unmodified deployment already uses.

Each `IntegrationRequest` write checks the registry revision. The returned `IntegrationSettings` exposes the names of saved environment variables and headers. Their values stay in the Host registry file with mode `0600`. Changing the executable, arguments, working directory or URL requires replacing existing values. Each save disables the server for review. `watchMcp` streams `McpConnectionView` rows for profile servers and sessions matching the exact enabled settings, including saved credentials. Rows contain the server name, transport, loading mode, scope, connection state and tool names. A registry change ends the stream.

### Source map

| File | Role |
|---|---|
| [`src/document.ts`](src/document.ts) | Validates saved plugin and server settings when the host reads an existing registry |
| [`src/manifest.ts`](src/manifest.ts) | Bounded, read-only scanner: discovery, containment checks, validation, diagnostics, fingerprint |
| [`src/directory.ts`](src/directory.ts) | Reads the Claude, Codex and npm catalogs, their counts and their images |
| [`src/contents.ts`](src/contents.ts) | Describes everything a scanned plugin declares, for display only |
| [`src/repositories.ts`](src/repositories.ts) | Reads GitHub marketplaces and extracts one plugin within the configured limits |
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

### MCP server management tool

#### What the model sees

The [MCP server management tool](../../../docs/tool-catalog.md#deepseek-aidsh-plugin-compat) returns the registry revision and each standalone server's name, transport and enabled state. `dsh-skill`, `dsh-mcp-client`, `dsh-hooks-claude-code` and `dsh-hooks-codex` render enabled contributions.

#### Token effect

The tool adds a declaration to the agent's catalog. Each call adds its result to the transcript.

#### KV Cache effect

Once mounted, an enabled skill, MCP tool or hook follows the KV-cache behavior of the package that renders it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what this package does not do. They are current package constraints, not a task backlog.

- **Manual MCP servers are global.** Enabled servers start for each new agent. Concurrent tests of the same server and settings revision share a connection. Saving a new revision cancels pending tests. Use the native MCP client configuration for deployment-specific overrides.
- **GitHub marketplaces.** For a repository you add, fi reads the default branch and installs plugin directories inside the same repository. The Claude directory also installs plugins from other GitHub repositories when the catalog pins a full commit.
- **Some popular plugins cannot be installed.** A plugin needs at least one skill, MCP server or hook that fi supports. Plugins that only contain commands or agents, use fields the scanner rejects or exceed the scan limits are listed with the reason.
- **Prompts and agents are read-only.** The directory and the installed list show Claude commands and agents, but fi does not add them to a session.
- **The fingerprint covers discovered files, not their behavior.** It hashes every manifest, skill, resource, MCP, and hook configuration file the scan discovers, but a hook command's own script, and any dependency it loads at run time, are outside the fingerprint and outside this package's execution-integrity guarantee.
- **Unsupported components stay visible, never active.** A skill field, hook event, hook type, or manifest key the scanner does not recognize is recorded as a diagnostic and cannot be enabled; there is no override.
- **Hook support.** fi waits for enabled `SessionStart` commands before the first request. The [Claude Code](../../hooks/hooks-claude-code/README.md) and [Codex](../../hooks/hooks-codex/README.md) bridges run synchronous command hooks. Plugin commands receive `PLUGIN_ROOT`, `PLUGIN_DATA`, `CLAUDE_PLUGIN_ROOT` and `CLAUDE_PLUGIN_DATA` as environment variables. Quote paths in shell commands.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The [plugin manager](../../client/ui-plugin-manager/README.md) owns browser controls. The [MCP client](../../mcp/mcp-client/README.md) owns discovery, tool loading and reconnection.

</details>
