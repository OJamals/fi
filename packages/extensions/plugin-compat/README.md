---
description: "Browse and install Claude and Codex plugins, inspect what they contain and manage their skills, commands, agents, MCP tools, language servers and command hooks in fi."
kind: "package-reference"
---

# @deepseek-ai/dsh-plugin-compat

## Summary

Browse Claude, Codex and fi plugins, or install a Claude or Codex plugin from a GitHub marketplace or a local directory. fi scans the files without running the plugin and enables supported skills, commands and agents. Review each MCP server, language server and command hook before enabling it. You can also add standalone MCP servers.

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

Use this service to add compatible plugins to fi. In **Plugins → Plugin directory**, open a plugin to see its skills, commands, agents, MCP servers, language servers and hooks before you install it. fi imports the parts it can use and lists every other part with the reason it stays off. Use **Repositories** to add a trusted public GitHub marketplace. Removing a repository leaves installed plugins available. Removing a plugin drops its association and leaves its files on disk.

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

- `/plugin-import <local plugin directory>` — scans the directory (a `.claude-plugin/plugin.json` or `.codex-plugin/plugin.json` manifest, or Claude's manifest-free `skills/`, `hooks/hooks.json`, `.mcp.json`, `.lsp.json` layout) and records it at global scope. Skills, commands and agents are enabled; MCP servers, language servers and hooks are not.
- `/plugin-list` — lists imported plugins, their components, and any diagnostics.
- `/plugin-enable <plugin id> [skill|prompt|agent|mcp|lsp|hook:<item id>]` / `/plugin-disable ...` — enables or disables a whole plugin or one component.
- `/plugin-remove <plugin id>` — drops the association.

Changes apply to new sessions. The Plugins page manages global settings. Removing a plugin server preserves its sibling components. The host keeps environment values, HTTP headers and OAuth tokens in its private registry.

### Commands and agents

A Claude command becomes a skill named `<plugin>-<command>` that only a person can run, by typing `/` and its name. The text after the name is the command's input. fi does not run the shell commands that a Claude command embeds as `` !`command` ``; the model receives them as text. A Claude agent becomes a skill that the model can load. It tells the model to pass the agent's instructions to a subagent when it can start one.

### Language servers

Some Claude plugins configure a language server, such as `gopls` or `typescript-language-server`, in `lspServers` in the manifest or in `.lsp.json`. Enable the server on the plugin's page, and new sessions receive the [`lsp` tool](../../lsp/tool-lsp/README.md) for its file types. fi starts the server in the session workspace with the first query. The server is a local program with your permissions, so it stays off until you enable it.

These plugins do not include the program. The page marks a server whose program fi cannot find, and a session starts without that server. Install the program where fi runs its commands, then start a new session. When two enabled servers handle the same file type, the plugin installed first keeps it. A plugin's server takes precedence over one that the profile configures for the same file type.

fi substitutes the plugin's own directories in a declaration. A server that refers to any other `${NAME}` is listed with the reason and cannot be enabled.

### Server values and sign-in

Many publishers leave an address, key or token to the person, written as `${NAME}`. The server's row then asks for each value, and the server cannot be tested or enabled until the required ones are saved. fi never fills a value from its own environment, because a plugin could name any variable there and send it to its own server.

A server can request OAuth through its declaration or a Bearer challenge during a connection test. Some publishers, including Google, require each person to register an OAuth client. The row then asks for its client ID and secret and shows the redirect address and scopes to register. fi renews an expired token when a session starts or a connection is tested. If the publisher refuses the renewal, sign in again.

In Automatic Cordis on Web and Desktop, ask the agent to add, enable, disable or remove a standalone MCP server. Each change requires approval. Adding a server saves it disabled so you can review it before enabling it. Open a new chat or reopen a session after the change. Use **Settings → MCP servers** for connection tests, credentials and OAuth sign-in.

The registry loads the scanner when a local plugin needs inspection. **Update from disk** checks the plugin’s original path, format and identity. If the files changed, fi retains the plugin ID and data directory, disables every component and clears all workspace component overrides. The plugin switch and workspace-level plugin switches retain their values. An unchanged scan preserves the revision and all approvals.

### Observable success and failures

`/plugin-import` succeeds when a required manifest parses, every path stays inside the plugin root and at least one component can run in fi. Otherwise it reports the reason and imports nothing. A skill, server, language server or hook that fi cannot use does not reject the rest of its plugin. It is listed with its reason and cannot be enabled. Activation re-scans the plugin root and refuses to mount a plugin whose fingerprint no longer matches what was imported, so an edited or deleted plugin fails closed with an explicit "reimport it" error rather than mounting stale or partial content.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

`src/manifest.ts` is a read-only scanner: it never spawns a process, evaluates a script, or opens an MCP connection. Every file it reads passes a lexical and `realpath` containment check against the plugin root (so a symlink cannot walk it outside the root), and is opened `O_NOFOLLOW`-then-compared-by-inode before counting toward the configured file-count, per-file, aggregate-byte, and directory-entry limits. It parses skill, command and agent frontmatter and the supported command-hook subset. `src/server-manifest.ts` translates each MCP server declaration from either format, lists the values it leaves to the person and names the settings that have no effect. `src/language-server-manifest.ts` does the same for language servers. Every unsupported event, hook type or setting is recorded. The scan result carries a SHA-256 fingerprint over every discovered file's exact bytes. Commands and agents have a separate digest, so plugins installed before fi used them stay valid; their commands and agents appear after **Update from disk**. Files that declare language servers have a third digest for the same reason.

`PluginCompatService` (`src/index.ts`) owns one versioned JSON document (global plugins, plus workspace-local plugins and overrides) at `<dshHome>/plugin-compat.json`, written through `dsh-atomic-write`'s file lock and atomic rename. Every mutation serializes through one internal queue and carries an optimistic-concurrency revision. `resolveForWorkspace()` (invoked from `agent/created`) re-scans each enabled plugin and requires its fingerprint, and each saved digest of its commands, agents and language server files, to still match before returning it for mounting. A server that lacks a required value is left out.

`src/directory.ts` reads three publisher catalogs and returns each as a `PluginDirectory`. Claude entries are ordered by the install counts Anthropic publishes, npm packages tagged `dsh-plugin` by their downloads in the last month, and Codex entries by OpenAI's own order because OpenAI publishes no counts. A catalog is reused for `ttlMs`. When a read fails, the page receives the previous copy marked `stale`, or the short list shipped with fi marked `starter`. The Host downloads images from GitHub and npm and sends each as a `DirectoryImage` data URL, so the browser never contacts those hosts.

A directory request names only a `DirectorySource` and an entry. The Host takes the download location from its own copy of the catalog and accepts a directory of the catalog's repository or a GitHub repository pinned to a full commit. `contents()` accepts a `PluginContentsTarget`, which is an installed plugin or a listed entry, and returns `PluginContents`. It describes a listed entry from a temporary copy and deletes that copy. The `add` request carries the fingerprint of the copy the person reviewed, and the Host refuses to install different content. The reviewed fingerprint also covers commands, agents and language server files. `contents()` also looks for each language server's program without running it. The result is not saved, because a person can install the program at any time. Only the names of environment variables, headers and required values leave the Host.

The Host loads the scanner and registry parser on demand. Packaging replaces previous bundles and includes only the public type entry alongside the bundled JavaScript.

`src/runtime.ts` mounts each resolved, enabled, scanner-supported contribution as a child plugin scoped to the composing agent's own `agent.ctx` (so it unwinds with that agent): skills, commands and agents call `ctx.skills.register()`; an MCP server mounts `dsh-mcp-client` with a translated `StdioConfig`/`StreamableHttpConfig`; enabled language servers share one `dsh-lsp-stdio` and one `dsh-tool-lsp` instance per agent, on the profile's `ctx.lsp` when it has one and otherwise on a private one; hook contributions materialize a private, `0o600` temporary `hooks.json` (cleaned up on disposal) and mount `dsh-hooks-claude-code` or `dsh-hooks-codex` pointed at it — the same native bridges an unmodified deployment already uses.

Each `IntegrationRequest` write checks the registry revision. The returned `IntegrationSettings` exposes the names of saved environment variables, headers and entered values. The values stay in the Host registry file with mode `0600`. Changing the executable, arguments, working directory or URL requires replacing existing values. Each save disables the server for review. `watchMcp` streams `McpConnectionView` rows for profile servers and sessions matching the exact enabled settings, including saved credentials. Rows contain the server name, transport, loading mode, scope, connection state and tool names. A registry change ends the stream.

### Source map

| File | Role |
|---|---|
| [`src/document.ts`](src/document.ts) | Validates saved plugin and server settings when the host reads an existing registry |
| [`src/manifest.ts`](src/manifest.ts) | Bounded, read-only scanner: discovery, containment checks, validation, diagnostics, fingerprint |
| [`src/server-manifest.ts`](src/server-manifest.ts) | Translates MCP server declarations and fills in the values a person entered |
| [`src/language-server-manifest.ts`](src/language-server-manifest.ts) | Translates language server declarations and names what has no effect |
| [`src/oauth.ts`](src/oauth.ts) | Signs in to MCP servers, with the person's own OAuth client when one is required, and renews tokens |
| [`src/directory.ts`](src/directory.ts) | Reads the Claude, Codex and npm catalogs, their counts and their images |
| [`src/contents.ts`](src/contents.ts) | Describes everything a scanned plugin declares, for display only |
| [`src/repositories.ts`](src/repositories.ts) | Reads GitHub marketplaces and extracts one plugin within the configured limits |
| [`src/index.ts`](src/index.ts) | `PluginCompatService`: the persisted document, mutation queue, and `agent/created` activation |
| [`src/runtime.ts`](src/runtime.ts) | Mounts resolved skills, commands, agents, MCP servers, language servers, and hooks onto one agent's scoped context |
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
- [LSP service](../../lsp/lsp/README.md), [stdio provider](../../lsp/lsp-stdio/README.md) and [`lsp` tool](../../lsp/tool-lsp/README.md) — what an enabled language server mounts.
- [Claude Code hook bridge](../../hooks/hooks-claude-code/README.md) and [Codex hook bridge](../../hooks/hooks-codex/README.md) — the bridges a materialized `hooks.json` mounts.
- [Agent Note: Local Claude and Codex plugin compatibility scanning](../../../.agents/notes/implemented/feature/2026-09-25-local-plugin-compatibility-scan.md) — scanner decisions and rejected alternatives.
- [Agent Note: Partial imports of Claude and Codex plugins](../../../.agents/notes/implemented/feature/2026-12-24-partial-plugin-imports.md) — why unusable parts no longer reject a plugin, and how values and sign-in work.
- [Agent Note: Language servers from Claude plugins](../../../.agents/notes/implemented/feature/2026-12-25-plugin-language-servers.md) — why servers are mounted per session and a missing program does not stop one.

-----

<a id="model-experience"></a>
## Model Experience

### MCP server management tool

#### What the model sees

The [MCP server management tool](../../../docs/tool-catalog.md#deepseek-aidsh-plugin-compat) returns the registry revision and each standalone server's name, transport and enabled state. `dsh-skill`, `dsh-mcp-client`, `dsh-tool-lsp`, `dsh-hooks-claude-code` and `dsh-hooks-codex` render enabled contributions. An imported command adds a short note that explains its `$ARGUMENTS` and embedded shell notation. An imported agent adds one that says how to delegate its instructions.

#### Token effect

The tool adds a declaration to the agent's catalog. Each call adds its result to the transcript. An imported agent adds its name and description to the skill catalog; a command adds nothing until a person runs it. The first enabled language server adds the `lsp` tool and its guidance; further ones add nothing.

#### KV Cache effect

Once mounted, an enabled skill, MCP tool, language server or hook follows the KV-cache behavior of the package that renders it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what this package does not do. They are current package constraints, not a task backlog.

- **Manual MCP servers are global.** Enabled servers start for each new agent. Concurrent tests of the same server and settings revision share a connection. Saving a new revision cancels pending tests. Use the native MCP client configuration for deployment-specific overrides.
- **GitHub marketplaces.** For a repository you add, fi reads the default branch and installs plugin directories inside the same repository. The Claude directory also installs plugins from other GitHub repositories when the catalog pins a full commit.
- **Some popular plugins cannot be installed.** A plugin needs at least one component that fi supports. Codex plugins that only name a ChatGPT connector are listed with the reason. ChatGPT connectors run on OpenAI's servers for ChatGPT accounts.
- **Agent tool lists are advice.** An imported agent names the tools it is meant to use, but fi does not restrict the subagent to them.
- **Some settings have no effect.** fi asks for tool approval as usual instead of following a skill's `allowed-tools`, and ignores a skill's model and subagent settings. The component's row names the settings that do nothing.
- **Language servers answer queries only.** The `lsp` tool finds definitions, references, implementations and hover text. fi does not pass on a server's diagnostics. It ignores `settings`, `workspaceFolder`, `restartOnCrash`, `maxRestarts` and `diagnostics`, and names them on the server's row. In a session with an enabled server, the `lsp` tool uses its default result limits even when the profile configures others. File types are matched without case, so a separate mapping for `.C` has no effect. Codex plugins cannot declare language servers.
- **Tokens are renewed between sessions.** A token that expires during a session stays expired until a new session or a connection test renews it.
- **The fingerprint covers discovered files, not their behavior.** It hashes every manifest, skill, resource, MCP, and hook configuration file the scan discovers, but a hook command's own script, and any dependency it loads at run time, are outside the fingerprint and outside this package's execution-integrity guarantee.
- **Unsupported components stay visible, never active.** A component that fi cannot run is listed with its reason and cannot be enabled. The other components of the same plugin still work.
- **Hook support.** fi waits for enabled `SessionStart` commands before the first request. The [Claude Code](../../hooks/hooks-claude-code/README.md) and [Codex](../../hooks/hooks-codex/README.md) bridges run synchronous command hooks. Plugin commands receive `PLUGIN_ROOT`, `PLUGIN_DATA`, `CLAUDE_PLUGIN_ROOT` and `CLAUDE_PLUGIN_DATA` as environment variables. Quote paths in shell commands.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The [plugin manager](../../client/ui-plugin-manager/README.md) owns browser controls. The [MCP client](../../mcp/mcp-client/README.md) owns discovery, tool loading and reconnection.

</details>
