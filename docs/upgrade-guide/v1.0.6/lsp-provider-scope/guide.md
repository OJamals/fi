---
kind: upgrade-guide
description: "A language server provider registered through an agent's context now serves only that agent."
---

# Language server providers follow the scope that registers them

## Change

In fi 1.0.6, `ctx.lsp.registerProvider()` made every provider available to all agents. A provider registered through an agent's context, for example by loading `@deepseek-ai/dsh-lsp-stdio` in an agent preset, now serves that agent only. It takes precedence there over a global provider for the same file extension. Providers loaded as profile rows still serve every agent.

This affects a composition that loads the provider in an agent preset and `@deepseek-ai/dsh-tool-lsp` as a profile row. The tool then reports that no LSP provider handles the file.

## Migration

1. Load `@deepseek-ai/dsh-lsp-stdio` and `@deepseek-ai/dsh-tool-lsp` in the same place: both in the agent preset for one kind of agent, or both as profile rows for all agents.
2. Ask an agent to find a definition in a file the server handles, and confirm that the `lsp` tool returns a location.
