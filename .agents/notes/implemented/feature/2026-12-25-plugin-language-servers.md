# Agent Note: Language servers from Claude plugins

Status: implemented

## Problem

Twelve plugins in the official Claude catalog only configure a language server. fi listed them with a reason and could not install them, although it already has a [language service](../../../../packages/lsp/README.md), a provider for local servers and an `lsp` tool. No shipped profile loads these three packages, and the service accepted one global provider for each file type.

## Decision

The [scanner](../../../../packages/extensions/plugin-compat/README.md) reads `lspServers` from the manifest and `.lsp.json`. The twelve plugins declare their servers in the manifest; at least one other plugin in the catalog uses only the file. The manifest wins for a repeated name, as in Claude Code. A server is one component with its own switch, and it starts off because it runs a local program.

Each session mounts its enabled servers through its own agent context, as it does MCP servers and hooks. The language service therefore keeps providers per scope, like the tool and skill registries. When the profile has no language service, the session receives a private one. The `lsp` tool appears only in sessions with at least one usable server, so a session without one pays no tokens for it.

The program is not part of the plugin. The page looks for it each time it reads the plugin and saves nothing, because a person installs the program outside fi. A session logs a missing program and starts without that server. An MCP server that fails to start still stops the session, because the model may rely on its tools; code navigation has text search as a substitute.

A first query that times out stops the server, so a slow server would never finish starting. The tool's time limit for a session is its default plus the longest `startupTimeout` its servers declare.

`${NAME}` references other than the plugin's directories make a server unusable. [Partial imports](2026-12-24-partial-plugin-imports.md) explains why fi does not read them from the environment. No language server in the catalog uses one, so the page has no form for them.

Files that declare language servers have a separate saved digest. Adding them to the existing fingerprint would have invalidated every saved plugin that contains `.lsp.json`.

## Alternatives considered

**Loading the language service and tool in the Web profile** would add the tool to every session, including those without a server.

**One private service for each session in every case** would hide the servers a profile configures from any session with an enabled plugin.

**Refusing to enable a server while its program is missing** would make the switch depend on a lookup that can be wrong, for example over a remote connection, and would need a second visit after the installation.

**Reading declarations from the marketplace entry** is unnecessary. Every plugin that has one there repeats it in its own files.

## Consequences

fi does not pass diagnostics from these servers to the model, although Claude Code does. Settings that fi ignores are named on the server's row. When two enabled servers handle one file type, the first plugin keeps it and the session logs the other. Plugins installed earlier keep working and offer their servers after an update from disk.

[Unit tests](../../../../packages/extensions/plugin-compat/tests/language-servers.spec.ts) cover declarations, saved plugins and sessions, and the [catalog tests](../../../../packages/extensions/plugin-compat/tests/directory.spec.ts) install all twelve declarations. A [browser test](../../../../apps/web/tests/language-server-plugin.e2e.ts) enables a server in the Web profile and queries it. No test runs the real language servers.
