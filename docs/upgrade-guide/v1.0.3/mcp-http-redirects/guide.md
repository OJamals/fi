---
kind: upgrade-guide
description: "MCP servers that redirect HTTP requests now require the final endpoint URL."
---

# Configure the final URL for each HTTP MCP server

English | [中文](guide.zh.md)

## Change

The Streamable HTTP client previously followed redirects. It now rejects them to keep custom headers and request data from reaching a different destination. Local stdio servers are unaffected.

## Migration

1. Confirm the final endpoint with the server operator, including any trailing slash.
2. Update the server’s `url` in your MCP configuration. In Plugins → Connections → MCP servers, edit the URL and re-enter any headers intended for that destination.
3. Use Test connection to confirm that the server returns its tool count without a redirect.
