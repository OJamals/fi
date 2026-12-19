# Automatic Cordis and project memory

English | [中文](agent-presets.zh.md)

Web and Desktop use one agent called **Automatic**. Choose a model and a project folder, then describe the task. You can move from reviewing code to writing release notes in the same chat. Your permissions stay in effect throughout.

## How the agent adapts

fi uses your message to select tool instructions. It can also check the working directory for project markers such as `.git`, `package.json` or `pyproject.toml`. A follow-up like “keep going” can refer back to a recent task. A new task replaces the previous tool guidance in the system prompt.

For example, “Find the failing tests” brings in file search and shell instructions. “Write a haiku” leaves those out. The model can look up other available tools as needed. Showing or hiding instructions never grants access to a tool.

## What carries across chats

In a recognized project, fi can recall preferences from completed requests in other chats attached to the same workspace folder. Use a short, direct statement in English. The examples below show the supported kinds of preference.

| Say this in one chat | Effect on a later request |
|---|---|
| “We use pnpm.” | fi can suggest pnpm for coding tasks. A single recognized lockfile takes priority. |
| “Always use Vitest.” | fi can suggest Vitest when you ask it to run tests. |
| “I prefer concise answers.” | fi can carry that preference into a new chat. Asking for detail overrides it for that request. |

For similar tasks, fi can also bring back instructions for read-only tools that worked before. A more recent failure suppresses an older success. Recall uses a limited window of chat history, so keep essential project rules in `AGENTS.md`.

## Correct or clear a preference

A newer preference replaces an earlier one. For example, send “Switch to Jest.” To suppress earlier preferences and tool outcomes, send **Forget project memory** as a message on its own. The reset applies while that message is in the recall window. Archiving or deleting a source chat excludes it from subsequent recall. These actions leave earlier prompts and logs intact.

## What the model receives

fi selects hints locally from existing session logs. The selected hints and tool instructions become part of the prompt sent to your model provider and recorded in the current chat. Recall excludes excerpts from other chats, tool output and attached Chrome page text. You need no separate memory service.

## Configuration and older chats

The [Web and Desktop bundle](../packages/bundle/web-app/README.md) declares Automatic once under the ID `ptc`, short for Programmatic Tool Calling. Cordis loads the plugins from that declaration. fi generates the working prompt as you chat and leaves the configuration files unchanged.

For recall limits and how to disable recall, see [adaptive tool presentation](../packages/core/agent-tool-presentation/README.md#use-this-package). If you used Standard, Minimal or Creator, check the [upgrade guide](upgrade-guide/v1.0.4/adaptive-cordis/guide.md) before reopening restricted sessions. Automatic offers more tools than the former Minimal preset.
