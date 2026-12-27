# Automatic Cordis and project memory

Web and Desktop use one agent called **Automatic**. Choose a model and a project folder, then describe the task. You can move from reviewing code to writing release notes in the same chat. Your permissions stay in effect throughout.

## How the agent adapts

fi uses your message to select tool instructions. It can also check the working directory for project markers such as `.git`, `package.json` or `pyproject.toml`. A follow-up like “keep going” can refer back to a recent task. fi adds tool guidance when a request needs it and keeps it for the rest of the chat. Your model provider can then reuse the earlier part of the conversation instead of processing it again.

For example, “Find the failing tests” in a code project brings in file search, editing and shell instructions. A new chat that starts with “Write a haiku” leaves those out. The model can look up other available tools as needed. Showing or hiding instructions never grants access to a tool.

## What carries across chats

Automatic recalls related conversations and decisions from ordinary chats attached to the same registered project folder. This works in writing folders and code repositories. For example, tell fi “We decided that the homepage background is indigo.” Once that turn finishes, ask “What color is the landing page?” in another chat. fi can find the decision even though you used different words.

Automatic also keeps explicit preferences separately. Use a short, direct statement in English.

| Say this in one chat | Effect on a later request |
|---|---|
| “We use pnpm.” | fi can suggest pnpm for coding tasks. A single recognized lockfile takes priority. |
| “Always use Vitest.” | fi can suggest Vitest when you ask it to run tests. |
| “I prefer concise answers.” | fi can carry that preference into a new chat. Asking for detail overrides it for that request. |

In a recognized code project, fi also uses recent requests to choose instructions for read-only tools that worked on similar tasks. A more recent failure suppresses an older success. Keep essential project rules in `AGENTS.md`.

## Correct or clear a preference

A newer preference replaces an earlier one. For example, send “Switch to Jest.” To suppress earlier conversations, preferences and tool outcomes, send **Forget project memory** as a message on its own. fi also removes recalled memory from what the model receives in that chat. Preferences and resets survive new chats and restarts through local checkpoints.

Archiving, deleting or detaching a chat excludes its contributions, including corrections and resets. Removing the chat that contains a reset can make an earlier preference eligible again. These actions leave earlier prompts and logs intact.

## What the model receives

Automatic searches on your device. Your current model provider can receive a relevant quote from another chat, including one you had with a different provider. fi labels the quote as untrusted background and records it in the receiving chat, next to your request. The model stops receiving the quote with your next request. The transcript and session log keep it. Search terms and vectors stay local.

| Request | What Automatic can include |
|---|---|
| A focused question | One relevant exchange. For a repeated question, the previous reply alone can suffice. |
| A recap or a question with several parts | Up to two distinct exchanges. |
| No qualifying match | No excerpt. |
| A request that includes “Ignore project memory” or “Ignore previous chats” | No conversation excerpts for this turn. Preferences and indexing remain enabled. Requests about computer memory, such as “without memory leaks”, do not opt out. |

The 909-byte limit covers all excerpts for one request, including their 141-byte heading, instructions and separators, in UTF-8. Preferences and tool guidance are separate. Matches can be wrong, especially for short requests. Verify important decisions against the original chat.

## What stays on your device

The local index retains up to eight decisions and eight other exchanges per chat. It favors short English statements and skips interrupted turns, forks, subagents, attached Chrome pages, tool results and reasoning. Filters can miss sensitive text. Use separate project folders for work that should stay separate.

For older chats without a compatible checkpoint, fi checks a limited amount of recent history. Reopen an older chat and complete a request there to refresh its checkpoint. You need no separate memory service.

## Configuration and older chats

The [Web and Desktop bundle](../packages/bundle/web-app/README.md) declares Automatic once under the ID `ptc`, short for Programmatic Tool Calling. Cordis loads the plugins from that declaration. fi generates the working prompt as you chat and leaves the configuration files unchanged.

To disable excerpts while keeping preferences, see the [upgrade guide](upgrade-guide/v1.0.5/semantic-project-memory/guide.md). For all recall limits, see [adaptive tool presentation](../packages/core/agent-tool-presentation/README.md#use-this-package). If you used Standard, Minimal or Creator, check the [upgrade guide](upgrade-guide/v1.0.4/adaptive-cordis/guide.md) before reopening restricted sessions. Automatic offers more tools than the former Minimal preset.
