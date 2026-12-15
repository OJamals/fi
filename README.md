<a id="fi"></a>

<div align="center">

<img src="apps/web/public/fi-logo.png" alt="fi" width="88">

**Your AI subscriptions, together in one agentic workspace.**

Sign in with the AI plans you already have (Claude, ChatGPT/Codex, Grok, GitHub Copilot, Cursor, and more) and choose the model for each conversation in one open-source coding app.

[![Latest release](https://img.shields.io/github/v/release/OJamals/fi?label=release)](https://github.com/OJamals/fi/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE) [![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey)](#download)

[Download](#download) · [Features](#features) · [Providers](#supported-providers) · [Get started](#get-started) · [Chrome](#fi-for-chrome) · [Run from source](#run-from-source) · [Contribute](.github/CONTRIBUTING.md)

</div>

![fi coding demo: connect a ChatGPT subscription, choose a model, build a focus timer, and run its tests](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-10-17/fi-coding-demo.gif)

Connect a ChatGPT subscription, pick a model, then build and test a focus-timer app. The clip is condensed; [watch the full video](https://github.com/OJamals/fi/raw/refs/heads/fi-readme-assets/2026-10-17/fi-coding-demo.mp4).

## Features

- **Every subscription in one picker.** Keep several providers signed in and choose a model per conversation. [API keys and custom endpoints](docs/user/guide/providers.md) sit alongside them.
- **A full coding agent.** File tools, terminals, planning, subagents, and persistent conversations in your own project folder.
- **Review every change.** Inspect each turn's file edits and [restore supported changes](packages/deliverables/workspace-changes/README.md).
- **Isolated worktrees.** Run tasks in [managed Git worktrees](packages/api/workspace-controller/README.md#managed-worktrees) that start from committed `HEAD`.
- **Built-in web search.** Uses your subscription's search when available and free Bing search otherwise. [Choose a provider](packages/fi/web-search-preferences/README.md).
- **Image generation.** Create and edit images with an eligible [Codex, Grok, or Antigravity account](packages/fi/tool-image-generation/README.md).
- **Plugins and MCP.** Add [MCP servers and plugins](packages/mcp/README.md), or [import Claude Code and Codex contributions](packages/extensions/plugin-compat/README.md); imported servers and hooks start disabled.
- **[Chrome side panel](#fi-for-chrome).** Continue a live desktop chat or ask about the current tab in a temporary chat. Review each proposed page action before it runs.
- **Desktop, web, or CLI.** Desktop apps for macOS, Windows, and Linux with automatic updates; the browser app and headless CLI run from source.

## Supported providers

Connect them in **Settings → Models → Sign in with your subscription**.

| Provider | How you connect |
|---|---|
| Claude, ChatGPT/Codex, Grok | [Subscription sign-in](packages/fi/client-ui-model-signin/README.md) |
| GitHub Copilot, Cursor, Kiro, Cline | [Browser, device, or account-key sign-in](packages/fi/llm-subscriptions/README.md) |
| Antigravity | [Google account sign-in](packages/fi/llm-antigravity/README.md) |
| OpenCode Console | [Console sign-in](packages/fi/llm-opencode/README.md) |
| Ollama Cloud | [Device approval](packages/fi/llm-ollama/README.md) |

Each provider keeps its own models, credits, and quotas, and a successful sign-in does not guarantee inference access.

## Download

[Download the latest stable build](https://github.com/OJamals/fi/releases/latest) for your platform.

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

## fi for Chrome

Keep the page open while you ask questions, continue a task from Desktop or fill a field. The current tab appears above the message box. **Select × before sending** to leave the page out of this conversation. **Add current tab** restores it. Removing the tab stops new captures and keeps earlier messages intact.

![The fi side panel reads the weekly report, calculates 15% growth and asks before clicking Show stations](apps/desktop/docs/chrome/proposal.webp)

### Open the side panel

1. Use Chrome 116 or later. In fi Desktop, choose **Show fi Tabs for Chrome** from the app menu. From a checkout, use the [fi-tabs folder](apps/desktop/resources/fi-tabs). If your installed app lacks **Connect Chrome…**, [run Desktop from this checkout](#run-from-source) for paired chats.
2. Go to `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the entire `fi-tabs` folder. If you already loaded this folder, click **Reload** on its extension card.
3. Open an ordinary web page and select **fi for Chrome** from Chrome’s Extensions menu. Pin it for quick access. Clicking the toolbar icon grants access to the current tab. After changing sites, click the icon again or choose **Allow access to this site** when offered.
4. For desktop chats, choose **Connect Chrome… → Copy pairing code** in fi. Paste the code only into the side panel within two minutes. Pair again after restarting either app. Choose **Disconnect Chrome** to revoke access.

| Choose | What you can do | Where the chat goes |
|---|---|---|
| **Desktop chat** | Open the chat title to search existing and running chats. Send a follow-up while fi works, or select **+** and choose a workspace. | The conversation syncs with Desktop. Review desktop agent permissions there. |
| **Temporary · fi** | Ask about a page with your default fi model. | Your provider receives the request. Closing the panel clears the conversation without creating a desktop chat. |
| **On device · Chrome** | Use [Chrome’s built-in model](https://developer.chrome.com/docs/ai/prompt-api) without pairing, where available. Chrome may need to download it first. | The conversation stays on the device and clears when you close the panel. |

### Try the bike rental demo

<details>
<summary>Run the sample report and see the result</summary>

From the repository root, serve the [sample report](apps/desktop/tests/fixtures/chrome/index.html) with Python 3. This command serves only the demo folder on your computer.

```sh
python3 -m http.server 8073 --bind 127.0.0.1 --directory apps/desktop/tests/fixtures/chrome
```

1. Open [Harbor Bikes](http://127.0.0.1:8073/) and click the fi toolbar icon. Check that **Harbor Bikes · Weekly report** appears above the message.
2. Ask “How much did rentals grow in percent? Open the station breakdown.” Rentals rose from 800 to 920, a 15% increase.
3. Check that the proposed target is **Show stations**, then select **Run on page**. The three stations appear. Ask “Which station gained the most rides?” Garden gained 70.
4. Select **×** on the tab chip. The composer now says **Add current tab**. Press Ctrl+C in the terminal when you finish the demo.

![The station table is visible, fi identifies Garden as the largest gain, and the tab has been removed from new messages](apps/desktop/docs/chrome/detach.webp)

Both screenshots come from one live Gemini Flash conversation in **Temporary · fi**. Wording varies by model. If you receive instructions without an action to review, ask fi to click **Show stations**.

</details>

On send, fi reads a limited amount of visible text and controls in the main document. It skips input values and editable regions. Visible text can still be sensitive. For page permissions, restricted pages and tab groups, see the [Chrome side panel guide](apps/desktop/README.md#chrome-side-panel).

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
