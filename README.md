<a id="fi"></a>

<div align="center">

<a href="apps/web/public/fi-logo.png#gh-light-mode-only"><img src="apps/web/public/fi-logo.png" alt="fi" width="72"></a><a href="apps/web/public/fi-logo-dark-background.png#gh-dark-mode-only"><img src="apps/web/public/fi-logo-dark-background.png" alt="fi" width="72"></a>

# One workspace for your AI subscriptions

fi is an open-source coding app for macOS, Windows, and Linux.<br>Switch models in the same chat and let agents work across your code, desktop, and browser.

**[Download Desktop 1.0.5](https://github.com/OJamals/fi/releases/tag/v1.0.5)** · [Chrome connector](#fi-for-chrome) · [Features](#features) · [Get started](#get-started) · [Source](#run-from-source)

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
- **Work in background Chrome tabs.** Assign a tab from the toolbar or ask Desktop to find an open tab.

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
- **[Browser Use](#fi-for-chrome).** With the fi for Chrome extension, an agent can fill out a form, click a button, and check the result in an assigned tab.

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

Use Chrome from fi Desktop while another tab is selected or the window is minimized. The toolbar popup shows connection status and tab controls. You can leave native Computer Use off.

1. In the updated Desktop app, open **Plugins → Computer Use → fi for Chrome → Set up in Chrome**.
2. At `chrome://extensions`, remove any old side panel version, enable **Developer mode**, choose **Load unpacked** and select the entire `fi-tabs` folder. Use Chrome 116 or later.
3. Keep Desktop running. Open **fi for Chrome** in the toolbar and check for **Connected**. Choose **Assign this tab**, or ask Desktop to find an existing tab by title or site.

The blue **fi** group marks assigned tabs. **Release** ends access without closing a tab. **Pause access** releases all tabs and prevents reconnection until you resume. See the [Chrome guide](apps/desktop/README.md#chrome-connector) for permissions and limitations.

<a id="try-the-bike-rental-demo"></a>

<details>
<summary>Try the bike rental demo</summary>

From the repository root, serve the [sample report](apps/desktop/tests/fixtures/chrome/index.html) locally with Python 3.

```sh
python3 -m http.server 8073 --bind 127.0.0.1 --directory apps/desktop/tests/fixtures/chrome
```

1. Open [Harbor Bikes](http://127.0.0.1:8073/), select **fi for Chrome → Assign this tab** and switch to another tab.
2. In Desktop ask “In the assigned Chrome tab, how much did rentals grow in percent? Click Show stations and tell me which station gained the most rides.”
3. Check for 15% growth and a gain of 70 rides at Garden. Press Ctrl+C in the terminal to stop the server.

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
