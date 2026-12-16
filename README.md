<a id="fi"></a>

<div align="center">

<img src="apps/web/public/fi-logo.png" alt="fi" width="72">

# Use your AI subscriptions in one chat

**Ask Claude to write a script. Switch to Codex with your ChatGPT subscription and turn the script into a video.**

fi (pronounced “figh”) is an open-source desktop app. Use Claude, ChatGPT, Grok, Kiro, Cline Pass and OpenCode in the same conversation.

[Download fi](https://github.com/OJamals/fi/releases/latest) · [Get started](#get-started) · [Features](#features) · [Providers](#supported-providers) · [Run from source](#run-from-source)

[![Latest release](https://img.shields.io/github/v/release/OJamals/fi?label=release)](https://github.com/OJamals/fi/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE) [![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey)](#download)

</div>

## From script to video

Connect your accounts in **Settings → Models** and open a project folder. This example uses Python, Pillow and FFmpeg on your computer.

1. **Choose Claude.** “Write three short title cards for a six-second video about Night Shift, a Detroit music festival on July 17.”
2. **Switch to Codex beside the send button.** “Turn those cards into a vertical video with animated text. Use Pillow and FFmpeg and save it as `teaser.mp4`.”

You only give the festival details once. The next provider receives the chat history. Review the commands before running them, then open `teaser.mp4` in your project folder.

## Features

These examples use the [desktop release](https://github.com/OJamals/fi/releases/latest).

| Feature | What you can do |
| --- | --- |
| [Computer Use](https://github.com/OJamals/fi/blob/v1.0.4/packages/computer-use/cua/README.md) | Let an agent inspect and operate approved Mac or Windows apps. Open **Plugins → Connections → Computer Use** and choose which apps it can access. |
| [Claude Code and Codex plugins](packages/extensions/plugin-compat/README.md) | Import trusted local plugins from both ecosystems under **Plugins → Codex & Claude Code**. Use [their skills together](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-12-15/two-plugins.png) in new chats. Approve MCP servers and command hooks individually. |
| [Custom web search](packages/fi/web-search-preferences/README.md) | Ask Claude to search with Exa or use Bing without an API key. Choose a provider independently of your chat model under **Plugins → Preferred web search**. |
| [Different models for subagents](https://github.com/OJamals/fi/blob/v1.0.4/packages/client/ui-settings-subagent/README.md) | Have one model build a page and another review it. Choose the default model for delegated work under **Plugins → Subagent**. |
| [Cordis agent presets](packages/preset/agent-preset/README.md) | Describe a job in chat and ask fi to generate a reusable preset with its own instructions and tools. Review the generated bundle before installing it. |

<details>
<summary>Generate a Code Review preset from a prompt</summary>

> Use the editing-cordis-compositions skill to generate a Cordis preset called Code Review. Look for bugs and missing tests. Cite the file and line for each finding and ask before editing. Show me the bundle and validate the patch before installation.

In [desktop v1.0.4](https://github.com/OJamals/fi/blob/v1.0.4/packages/bundle/web-app/README.md), new chats choose tools automatically. You can ask for a preset directly. Profiles with the [manual preset picker](packages/client/ui-agent-preset/README.md) also offer **Creator mode**. Preset instructions guide the agent. [Permissions](docs/SAFETY.md) determine which actions it can take.

</details>

<details>
<summary>More ways to work in fi</summary>

- Edit files, run tests in [integrated terminals](packages/client/ui-sidebar-terminal/README.md) and [review or restore edits](packages/deliverables/workspace-changes/README.md).
- Run tasks in [isolated Git worktrees](packages/api/workspace-controller/README.md#managed-worktrees) from committed `HEAD`.
- [Generate images](packages/fi/tool-image-generation/README.md) with an eligible Codex, Grok or Antigravity account.
- Connect [MCP servers](packages/mcp/README.md) or use [fi for Chrome](https://github.com/OJamals/fi/tree/v1.0.4#fi-for-chrome) to continue a desktop chat in the browser.

</details>

## Supported providers

Connect accounts under **Settings → Models → Sign in with your subscription**. You can also use [API keys and custom endpoints](docs/user/guide/providers.md).

| Provider | How you connect |
|---|---|
| Claude, ChatGPT/Codex, Grok | [Subscription sign-in](packages/fi/client-ui-model-signin/README.md) |
| GitHub Copilot, Cursor, Kiro, Cline Free and Pass | [Browser, device, or account-key sign-in](packages/fi/llm-subscriptions/README.md) |
| Antigravity | [Google account sign-in](packages/fi/llm-antigravity/README.md) |
| OpenCode Console | [Console sign-in](packages/fi/llm-opencode/README.md) |
| Ollama Cloud | [Device approval](packages/fi/llm-ollama/README.md) |

Each provider sets its own model access, usage limits and pricing. See the [desktop release guide](https://github.com/OJamals/fi/tree/v1.0.4#supported-providers) for the packaged app.

## Download

[Open the latest stable release](https://github.com/OJamals/fi/releases/latest) and choose the file for your platform under **Assets**.

| Platform | File | Signing |
|---|---|---|
| macOS · Apple Silicon | `fi-<version>-mac-arm64.dmg` | Signed and notarized |
| Windows · x64 | `fi-<version>-win-x64-unsigned.exe` | Unsigned |
| Linux · x64 | `fi-<version>-linux-x64.AppImage` | Unsigned |

On macOS, drag fi from the DMG into Applications. On Linux, make the AppImage executable. Installed apps check [GitHub Releases](https://github.com/OJamals/fi/releases) for updates. Use **Check for Updates** in the app menu.

## Get started

1. Open fi and choose a project folder.
2. In **Settings → Models**, sign in with a subscription or add an API provider.
3. Pick a model for the conversation.
4. Describe a task, approve the permissions it requests, and review the file changes.

Read the [safety guide](docs/SAFETY.md) before granting tools access to local files or commands.

## Redesign challenge

[Download the festival page, prompt and both redesigns](https://github.com/OJamals/fi/raw/refs/heads/fi-readme-assets/2026-12-15/night-shift.zip). Open `index.html`, `claude.html` and `codex.html` offline to compare the original with each result.

<details>
<summary>See the two designs and try the same prompt</summary>

![Claude Code and Codex redesigned the same festival page.](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-12-15/night-shift.gif)

We ran the separately installed Claude Code and Codex CLIs in two fi terminals. Each used its own sign-in. To repeat the comparison, give each agent a separate copy of the [original page](examples/night-shift/index.html) and the [same prompt](examples/night-shift/prompt.txt). Try the ticket controls in [Claude’s version](examples/night-shift/claude.html) and [Codex’s version](examples/night-shift/codex.html).

</details>

<a id="run"></a>

## Run from source

Requires Node.js `^22.19.0 || >=24.0.0` and pnpm `11.7.0`.

```sh
git clone https://github.com/OJamals/fi.git
cd fi
pnpm install
pnpm run dev:desktop
```

Use `pnpm run dev:web` for the browser app. The web app and headless CLI keep state in `~/.fi`. The CLI is `fi-cli`, and runtime configuration uses `FI_*` environment variables.

## Contributing

Try one task in a small project and [report what worked or failed](https://github.com/OJamals/fi/issues/new?template=bug.md) with your app version, OS, provider, and exact model ID. Remove credentials and private content from logs. Code and documentation contributions are welcome. See [contributing](.github/CONTRIBUTING.md), [development](docs/development.md), [architecture](docs/architecture.md), and [desktop packaging](apps/desktop/README.md). Agents follow [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE) · [Third-party notices](docs/THIRD_PARTY_NOTICES.md). fi builds on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), originally developed by DeepSeek AI, and [Cordis](https://github.com/cordiverse/cordis).
