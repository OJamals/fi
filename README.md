<a id="fi"></a>

<div align="center">

<a href="apps/web/public/fi-logo.png#gh-light-mode-only"><img src="apps/web/public/fi-logo.png" alt="fi" width="72"></a><a href="apps/web/public/fi-logo-dark-background.png#gh-dark-mode-only"><img src="apps/web/public/fi-logo-dark-background.png" alt="fi" width="72"></a>

# One workspace for your AI subscriptions

fi is an open-source coding app for macOS, Windows, and Linux.<br>Switch models in the same chat and let agents work across your code, desktop, and browser.

**[Download Desktop 1.0.5](https://github.com/OJamals/fi/releases/tag/v1.0.5)** · [Chrome 2.4.1](#fi-for-chrome) · [Features](#features) · [Get started](#get-started) · [Source](#run-from-source)

[![Latest release](https://img.shields.io/github/v/release/OJamals/fi?label=release)](https://github.com/OJamals/fi/releases/latest) [![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[![Beatlab demo. The user switches from Codex to Claude in the same chat and adds a bass line to a drum machine.](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-12-19/fi-beatlab-preview.webp)][film]

**[Download the full video][film]** · 1:14 · MP4 · 38 MB

Build a drum machine with Codex, then ask Claude to add a bass line in the same chat.

<sub>The demo uses scripted replies and a simulated desktop interaction.</sub>

</div>

[film]: https://github.com/OJamals/fi/raw/refs/heads/fi-readme-assets/2026-12-19/fi-extended.mp4

## What’s new in 1.0.5

- **Keep project preferences across chats.** The Automatic preset can recall relevant instructions from earlier chats in the same project.
- **Install plugins from their catalogs.** Open **Plugins → Plugin repositories** to browse Claude Code and Codex plugins. Manage hooks and MCP servers in Settings.
- **Choose a model in Chrome.** The side panel keeps your keyboard selection when a chat title changes. Reload the extension after updating Desktop.

If you use custom profiles, review the changes to [agent presets](docs/upgrade-guide/v1.0.4/adaptive-cordis/guide.md), [image input checks](docs/upgrade-guide/v1.0.4/image-input/guide.md), and [subscription output limits](docs/upgrade-guide/v1.0.4/subscription-output/guide.md). When a model omits its image capabilities, fi may send a synthetic image to check support. Your provider may charge for that request.

## Features

**[Multiple subscriptions](#supported-providers).** Stay signed in to Claude, ChatGPT, Grok, Copilot, and more. Pick a model per chat and choose a [different model for subagents](packages/client/ui-settings-subagent/README.md).

### How Cordis adapts to your project

The Cordis agent harness combines your enabled tools and skills in one [Automatic preset](docs/agent-presets.md) for Desktop and Web. You choose the model and permissions. fi adjusts the instructions for each task.

- **Tools on demand.** “Run the tests” brings in file search and terminal instructions. “Draft release notes” leaves them out. The agent can look up other available tools by name.
- **[Adaptive project memory](docs/agent-presets.md#what-carries-across-chats).** Tell fi “Always use Vitest.” In other chats in the same project, fi can recall that preference and which read-only tools helped with similar tasks. Your current request takes priority.
- **[Long conversations](packages/compaction/compaction-basic/README.md).** Near the model’s context limit, fi trims large tool results first. If it still needs room, it summarizes older messages and keeps recent ones intact.

### Agents and automations

- **[Agent-to-agent messaging](packages/subagent/tool-subagent-control/README.md).** Agents in separate live chats on the same fi host can ask each other questions and share findings.
- **[Agent Teams](packages/experimental/agent-team-profile/README.md).** Ask a lead agent to split work among named teammates. Track progress on a shared task board.
- **[Automations](docs/user/guide/schedule.md).** Schedule one-time or recurring follow-ups in a chat. Try “Remind me to review open issues every Monday at 9 AM.”

Turn on **Agent Teams** or **Automation tasks** under **Plugins → Experimental plugins**. Keep fi running for on-time reminders.

### Plugins and app control

- **[Claude Code and Codex plugins](packages/extensions/plugin-compat/README.md).** Download plugins directly from **Plugins → Plugin repositories**. Start a new chat to use skills from both catalogs together. Imported MCP servers and hooks stay off until you enable them.
- **[DeepSeek Harness plugins](packages/client/ui-plugin-manager/README.md#installing-a-bundle).** Choose **Plugins → Add plugin** to install a compatible bundle by package name, Git URL, or local path.
- **[Native Computer Use](packages/computer-use/cua/README.md).** Let an agent inspect windows, click controls, and type in the apps you allow on macOS or Windows.
- **[Browser Use](#fi-for-chrome).** With the fi for Chrome extension, an agent can fill out a form, click a button, and check the result in the attached tab.

<details>
<summary>More tools for coding, research, and design</summary>

- Edit files, run terminal commands, and test changes in an [isolated Git worktree](packages/api/workspace-controller/README.md#managed-worktrees).
- Review each turn’s file changes and [restore supported edits](packages/deliverables/workspace-changes/README.md).
- Choose a [web search provider](packages/fi/web-search-preferences/README.md) independently of your chat model.
- [Generate or edit images](packages/fi/tool-image-generation/README.md) with an eligible Codex, Grok, or Antigravity account.

</details>

<a id="download"></a>

## Get started

1. [Download fi](https://github.com/OJamals/fi/releases/latest) for macOS, Windows, or Linux and open a project folder.
2. In **Settings → Models**, sign in with a subscription or add an [API key or custom endpoint](docs/user/guide/providers.md).
3. Choose a model beside the message box. Ask “How do I run this project’s tests?” Then switch models and ask “Run them and explain any failures.”

Review [tool permissions](docs/SAFETY.md) before granting access to files, commands, or apps.

<details>
<summary>Installer files and updates</summary>

| Platform | Installer | Signing |
|---|---|---|
| macOS · Apple Silicon | [fi-1.0.5-mac-arm64.dmg](https://github.com/OJamals/fi/releases/download/v1.0.5/fi-1.0.5-mac-arm64.dmg) | Signed and notarized |
| Windows · x64 | [fi-1.0.5-win-x64-unsigned.exe](https://github.com/OJamals/fi/releases/download/v1.0.5/fi-1.0.5-win-x64-unsigned.exe) | Unsigned |
| Linux · x64 | [fi-1.0.5-linux-x64.AppImage](https://github.com/OJamals/fi/releases/download/v1.0.5/fi-1.0.5-linux-x64.AppImage) | Unsigned |

On macOS, drag fi into Applications. On Linux, make the AppImage executable. Desktop checks for updates automatically. You can also choose **Check for Updates** in the app menu.

</details>

## Supported providers

Choose **Settings → Models → Sign in with your subscription** for each provider. Each plan has its own models, pricing, and usage limits.

| Provider | How to connect |
|---|---|
| Claude, ChatGPT (Codex), Grok | [Subscription sign-in](packages/fi/client-ui-model-signin/README.md) |
| GitHub Copilot, Cursor, Kiro, Cline Free and Pass | [Browser, device, or account key](packages/fi/llm-subscriptions/README.md) |
| Antigravity | [Google account](packages/fi/llm-antigravity/README.md) |
| OpenCode Console | [Device approval](packages/fi/llm-opencode/README.md) |
| Ollama Cloud | [Device approval](packages/fi/llm-ollama/README.md) |

## fi for Chrome

Continue a desktop chat or ask about a page in Chrome’s side panel. You can leave native Computer Use off. Remove the attached tab before sending to keep the page out of your next message.

<a id="open-the-side-panel"></a>

<details>
<summary>Install the extension and pair with Desktop</summary>

1. In Desktop, open **Plugins → Computer Use → fi for Chrome** and choose **Set up in Chrome**. You can also [download Chrome 2.4.1](https://github.com/OJamals/fi/releases/download/v1.0.5/fi-for-chrome-2.4.1.zip) and unzip it into a permanent folder.
2. In Chrome 116 or later, open `chrome://extensions`, enable **Developer mode**, select **Load unpacked**, and choose the entire `fi-tabs` folder.
3. Open **fi for Chrome** from the toolbar. In Desktop, choose **Connect Chrome… → Copy pairing code**. Paste it only into the side panel within two minutes. Pairing gives Chrome access to your desktop chats. Choose **Disconnect Chrome** to revoke access.

**Already installed?** If you loaded the bundled folder, click **Reload** on fi for Chrome at `chrome://extensions` after updating Desktop. If you installed from a ZIP, replace the files in the same folder first. Confirm the extension shows version 2.4.1.

An attached page can share visible text and controls with your model. With **Full access**, Desktop chats can act on the page without asking first. Otherwise, review each proposed action before choosing **Run on page**.

The [Chrome guide](apps/desktop/README.md#chrome-side-panel) covers automatic reconnection, temporary chats, on-device chat, and site permissions.

</details>

<a id="try-the-bike-rental-demo"></a>

<details>
<summary>Try the bike rental demo</summary>

From the repository root, serve the [sample report](apps/desktop/tests/fixtures/chrome/index.html) locally with Python 3.

```sh
python3 -m http.server 8073 --bind 127.0.0.1 --directory apps/desktop/tests/fixtures/chrome
```

1. Open [Harbor Bikes](http://127.0.0.1:8073/) and select **fi for Chrome**. In **Temporary · fi**, ask “How much did rentals grow in percent? Click Show stations.”
2. Check that fi reports 15% growth and [proposes the right button](apps/desktop/docs/chrome/proposal.webp). Choose **Run on page**.
3. Ask “Which station gained the most rides?” [Garden gained 70](apps/desktop/docs/chrome/detach.webp). Press Ctrl+C in the terminal to stop the server.

</details>

<a id="run"></a>

## Run from source

Install Node.js `^22.19.0 || >=24.0.0` and pnpm `11.7.0`.

```sh
git clone --depth 1 https://github.com/OJamals/fi.git
cd fi
pnpm install
pnpm run build
pnpm run start:desktop
```

For the web app, run `pnpm run start:web` after the build. See the [CLI guide](apps/cli/README.md) for headless tasks and the [development guide](docs/development.md) for build and test instructions.

## Contributing

[Report a bug](https://github.com/OJamals/fi/issues/new?template=bug.md) or read the [contribution guide](.github/CONTRIBUTING.md). For implementation details, see the [architecture overview](docs/architecture.md) and [desktop packaging guide](apps/desktop/README.md).

## License

fi is available under the [MIT license](LICENSE). It builds on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) by DeepSeek AI and [Cordis](https://github.com/cordiverse/cordis). See the [third-party notices](docs/THIRD_PARTY_NOTICES.md).
