<a id="fi"></a>

<div align="center">

<img src="apps/web/public/fi-logo.png" alt="fi" width="88">

**Switch AI models mid-chat and use Claude Code and Codex skills together.**

fi is an open-source coding app. Connect your accounts, choose a model for each turn and review edits in one workspace.

[![Latest release](https://img.shields.io/github/v/release/OJamals/fi?label=release)](https://github.com/OJamals/fi/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE) [![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey)](#download)

[Download fi](https://github.com/OJamals/fi/releases/latest) · [Try the redesign challenge](#redesign-challenge) · [Features](#features) · [Providers](#supported-providers) · [Get started](#get-started) · [Run from source](#run-from-source) · [Contribute](.github/CONTRIBUTING.md)

</div>

[![Claude Code and Codex turned the same festival listing into two animated posters with working ticket counters. Download the sample and both results.](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-12-15/night-shift.gif)](https://github.com/OJamals/fi/raw/refs/heads/fi-readme-assets/2026-12-15/night-shift.zip)

## Redesign challenge

[Download the starter and both designs](https://github.com/OJamals/fi/raw/refs/heads/fi-readme-assets/2026-12-15/night-shift.zip). Unzip the files and open `index.html`, `claude.html` and `codex.html` in a browser. All three work offline. Add a ticket to each page and watch the total change from $40 to $80.

To try it yourself, put a copy of [the starter](examples/night-shift/index.html) in each of two empty folders. Open each folder as a workspace in fi and give each agent [the same prompt](examples/night-shift/prompt.txt). Which design would you ship?

<details>
<summary>How the two designs were made</summary>

We ran the separately installed Claude Code and Codex CLIs in [fi’s integrated terminals](packages/client/ui-sidebar-terminal/README.md). Each CLI used its own sign-in. [Claude Code](examples/night-shift/claude.html) animated an equalizer. [Codex](examples/night-shift/codex.html) drew a city skyline. Both kept the ticket count between one and six and showed the correct total at $40 per ticket in our browser checks. The event is fictional and the pages take no payments.

</details>

## Switch models in one conversation

In [Settings → Models](#get-started), connect two accounts and add their models. Start a chat with one model, then open the model picker beside the send button and select another for the next message. The next provider receives the conversation context, so choose accounts you trust with the project.

In [this exchange](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-12-15/one-chat.png), Claude Haiku 4.5 through Kiro got the festival brief and a $40 ticket price. We switched to Cline Free and asked how much two tickets cost. It answered $80 without a reminder of the price.

<details>
<summary>Use skills from both Claude Code and Codex</summary>

Open **Plugins → Codex & Claude Code** and enter the absolute path to a trusted local plugin folder. Choose **Import plugin**, then repeat for the other folder. Start a new session to use the supported skills. Imported MCP servers and command hooks stay off until you enable each one.

[See both imports in fi](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-12-15/two-plugins.png). Claude Code’s Frontend Design and Codex’s Product Design provided eleven skills in this example. The Product Design plugin’s separate agents were unsupported. [Check import compatibility](packages/extensions/plugin-compat/README.md).

</details>

## Checkout challenge

Click **Apply** twice and a $100 print costs $64. Add a second print and the discount disappears. Can your agent fix both bugs with one prompt?

1. Open [index.html](examples/checkout/index.html) on GitHub and choose **Download raw file**. Save it in an empty folder and open the file in your browser. **Run 6 checks** should show **3/6**. The sample works offline and takes no payments.
2. Open the folder in fi and [choose a model](#get-started). For a comparison, make a second copy of the original folder and open it as a separate workspace.
3. Give each agent the same prompt, inspect its changes, then reload each file and run the checks again.

> Fix the coupon in index.html. STUDIO20 should take 20% off the current subtotal once, even after quantity changes. Removing the coupon must restore the full subtotal. Keep the controls and layout intact. Only edit the cart logic in the first script. Leave the six checks unchanged. Explain your fix in one sentence.

<details>
<summary>Compare the two patches and see the scores</summary>

In one recorded run, Claude Code and Codex each passed **6/6**. Both started with identical files and left the six checks unchanged. [Claude Code](examples/checkout/claude.diff) recalculated the total on every render. [Codex](examples/checkout/codex.diff) also removed the stored total, so the click handlers only update the quantity and coupon state.

The recording uses the separately installed Claude Code and Codex CLIs in [fi’s integrated terminals](packages/client/ui-sidebar-terminal/README.md). Each CLI used its own sign-in. The checks ran in Chromium. The [short video](https://github.com/OJamals/fi/raw/refs/heads/fi-readme-assets/2026-12-15/checkout.mp4) condenses the run.

</details>

## Features

- **Every subscription in one picker.** Keep several providers signed in and choose a model for each message. [API keys and custom endpoints](docs/user/guide/providers.md) sit alongside them.
- **A full coding agent.** File tools, terminals, planning, subagents, and persistent conversations in your own project folder.
- **Review every change.** Inspect each turn's file edits and [restore supported changes](packages/deliverables/workspace-changes/README.md).
- **Isolated worktrees.** Run tasks in [managed Git worktrees](packages/api/workspace-controller/README.md#managed-worktrees) that start from committed `HEAD`.
- **Built-in web search.** Uses your subscription's search when available and free Bing search otherwise. [Choose a provider](packages/fi/web-search-preferences/README.md).
- **Image generation.** Create and edit images with an eligible [Codex, Grok, or Antigravity account](packages/fi/tool-image-generation/README.md).
- **Plugins and MCP.** Add [MCP servers and plugins](packages/mcp/README.md), or [import Claude Code and Codex contributions](packages/extensions/plugin-compat/README.md); imported servers and hooks start disabled.
- **[fi for Chrome](https://github.com/OJamals/fi/tree/v1.0.4#fi-for-chrome).** Continue a desktop conversation in the side panel and approve proposed page actions. The extension loads unpacked from the desktop app.
- **Desktop, web, or CLI.** Desktop apps for macOS, Windows, and Linux with automatic updates; the browser app and headless CLI run from source.

## Supported providers

These are the sign-in options in this source checkout. The [release guide](https://github.com/OJamals/fi/tree/v1.0.4#supported-providers) lists providers for the packaged app.

Connect them in **Settings → Models → Sign in with your subscription**.

| Provider | How you connect |
|---|---|
| Claude, ChatGPT/Codex, Grok | [Subscription sign-in](packages/fi/client-ui-model-signin/README.md) |
| GitHub Copilot, Cursor, Kiro, Cline, Gemini Code Assist | [Browser, device, or account-key sign-in](packages/fi/llm-subscriptions/README.md) |
| Antigravity | [Google account sign-in](packages/fi/llm-antigravity/README.md) |
| OpenCode Console | [Console sign-in](packages/fi/llm-opencode/README.md) |
| Ollama Cloud | [Device approval](packages/fi/llm-ollama/README.md) |

Each provider keeps its own models, credits, and quotas, and a successful sign-in does not guarantee inference access. Gemini Code Assist also needs a configured Google OAuth client and an eligible project.

## Download

[Open the latest stable release](https://github.com/OJamals/fi/releases/latest) and choose the file for your platform under **Assets**.

| Platform | File | Signing |
|---|---|---|
| macOS · Apple Silicon | `fi-<version>-mac-arm64.dmg` | Signed and notarized |
| Windows · x64 | `fi-<version>-win-x64-unsigned.exe` | Unsigned |
| Linux · x64 | `fi-<version>-linux-x64.AppImage` | Unsigned |

On macOS, drag fi from the DMG into Applications. On Linux, make the AppImage executable. Installed apps check [GitHub Releases](https://github.com/OJamals/fi/releases) for updates; use **Check for Updates** in the app menu.

## Get started

1. Open fi and choose a project folder.
2. In **Settings → Models**, sign in with a subscription or add an API provider.
3. Pick a model for the conversation.
4. Describe a task, approve the permissions it requests, and review the file changes.

Read the [safety guide](docs/SAFETY.md) before granting tools access to local files or commands.

<details>
<summary>Watch a ChatGPT subscription build and test a focus timer</summary>

![fi coding demo: connect a ChatGPT subscription, choose a model, build a focus timer, and run its tests](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-10-17/fi-coding-demo.gif)

Connect a ChatGPT subscription, pick a model, then build and test a focus-timer app. [Watch the full video](https://github.com/OJamals/fi/raw/refs/heads/fi-readme-assets/2026-10-17/fi-coding-demo.mp4).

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

Use `pnpm run dev:web` for the browser app. The web app and headless CLI keep state in `~/.fi`; the CLI is `fi-cli`, and runtime configuration uses `FI_*` environment variables.

## Contributing

Try one task in a small project and [report what worked or failed](https://github.com/OJamals/fi/issues/new?template=bug.md) with your app version, OS, provider, and exact model ID; remove credentials and private content from logs. Code and documentation contributions are welcome: see [contributing](.github/CONTRIBUTING.md), [development](docs/development.md), [architecture](docs/architecture.md), and [desktop packaging](apps/desktop/README.md). Agents follow [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE) · [Third-party notices](docs/THIRD_PARTY_NOTICES.md). fi builds on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), originally developed by DeepSeek AI, and [Cordis](https://github.com/cordiverse/cordis).
