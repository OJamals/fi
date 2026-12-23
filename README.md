<a id="fi"></a>

<div align="center">

<a href="apps/web/public/fi-logo.png#gh-light-mode-only"><img src="apps/web/public/fi-logo.png" alt="fi" width="72"></a><a href="apps/web/public/fi-logo-dark-background.png#gh-dark-mode-only"><img src="apps/web/public/fi-logo-dark-background.png" alt="fi" width="72"></a>

# One workspace for your AI subscriptions

fi is an open-source coding app for macOS, Windows, and Linux.<br>Switch models in the same chat and let agents work across your code, desktop, and browser.

**[Download 1.0.5 stable](https://github.com/OJamals/fi/releases/tag/v1.0.5)** · [Try 1.0.6-beta.1](https://github.com/OJamals/fi/releases/tag/v1.0.6-beta.1) · [Project memory](#project-memory) · [Chrome connector](#fi-for-chrome) · [Get started](#get-started)

[![Latest stable release](https://img.shields.io/github/v/release/OJamals/fi?label=stable)](https://github.com/OJamals/fi/releases/latest) [![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[![Beatlab demo. The user switches from Codex to Claude in the same chat and adds a bass line to a drum machine.](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-12-19/fi-beatlab-preview.webp)][film]

**[Download the full video][film]** · 1:14 · MP4 · 38 MB

Build a drum machine with Codex, then ask Claude to add a bass line in the same chat.

<sub>The demo uses scripted replies and a simulated desktop interaction.</sub>

</div>

[film]: https://github.com/OJamals/fi/raw/refs/heads/fi-readme-assets/2026-12-19/fi-extended.mp4

## What’s new in 1.0.6 beta

Download **fi Desktop 1.0.6-beta.1** for [macOS on Apple silicon][beta-mac] or [Windows x64][beta-win]. Install the beta manually to try these features. **1.0.5 remains the stable release.**

[beta-mac]: https://github.com/OJamals/fi/releases/download/v1.0.6-beta.1/fi-1.0.6-beta.1-mac-arm64.dmg
[beta-win]: https://github.com/OJamals/fi/releases/download/v1.0.6-beta.1/fi-1.0.6-beta.1-win-x64-unsigned.exe

- **[Recall a decision in another chat](#project-memory).** Automatic searches earlier conversations in the same project, even when you phrase a question differently.
- **[Work in background tabs](#fi-for-chrome).** Assign tabs to Desktop with the Chrome 3 connector. fi can work across tabs and check the results while you keep typing in your current tab.
- **[Watch an approved app](apps/desktop/README.md#native-computer-use).** Open **Preview window** to follow native Computer Use on macOS and Windows.

### In 1.0.5 stable

- **Reuse project preferences.** Automatic can carry choices such as a test runner or reply length across chats.
- **Install plugins from their catalogs.** Open **Plugins → Plugin repositories** to browse Claude Code and Codex plugins. Manage hooks and MCP servers in Settings.
- **Choose a model in Chrome.** Desktop 1.0.5 includes the 2.4.1 side panel. The beta’s [Chrome 3 connector](#fi-for-chrome) moves the conversation into Desktop.

If you use custom profiles, review the changes to [agent presets](docs/upgrade-guide/v1.0.4/adaptive-cordis/guide.md), [image input checks](docs/upgrade-guide/v1.0.4/image-input/guide.md), and [subscription output limits](docs/upgrade-guide/v1.0.4/subscription-output/guide.md). When a model omits its image capabilities, fi may send a synthetic image to check support. Your provider may charge for that request.

## Features

**[Multiple subscriptions](#supported-providers).** Stay signed in to Claude, ChatGPT, Grok, Copilot, and more. Pick a model per chat and choose a [different model for subagents](packages/client/ui-settings-subagent/README.md).

### How Cordis adapts to your project

The Cordis agent harness combines your enabled tools and skills in one [Automatic preset](docs/agent-presets.md) for Desktop and Web. You choose the model and permissions. fi adjusts the instructions for each task.

- **Tools on demand.** “Run the tests” brings in file search and terminal instructions. “Draft release notes” leaves them out. The agent can look up other available tools by name.
- **Project preferences.** Say “Always use Vitest” in one chat. When you ask to run tests in another chat in the same project, fi can reuse that choice.
- **[Long conversations](packages/compaction/compaction-basic/README.md).** Near the model’s context limit, fi trims large tool results first. If it still needs room, it summarizes older messages and keeps recent ones intact.

### Project memory

Open two chats in the same project folder. Tell the first chat “We decided that the homepage background is indigo.” Once that turn finishes, ask the second chat “What color is the landing page?”

![fi searches the Website project locally and quotes the earlier color decision in the second chat’s logged prompt.](docs/assets/project-memory.svg)

The search runs locally. Your selected model provider can receive a matching excerpt, even if you used another provider in the first chat. A focused question gets at most one excerpt. A recap can include two. The entire conversation memory section fits in 768 UTF-8 bytes. If no match qualifies, fi leaves it out.

Add **Ignore project memory** to a request to skip excerpts for that turn. See [project memory controls](docs/agent-presets.md#what-the-model-receives) to manage preferences, reset recall or disable sharing.

<details>
<summary>Project memory benchmark on 11,832 questions</summary>

We compared two development builds with the same local model and 768-byte memory limit. Half the questions had a target in project memory. The rest tested whether fi would leave unrelated history out of the prompt.

| Measure | Previous selector | Current selector |
|---|---:|---:|
| Questions that retrieved the target | 4,702 / 5,916 | 4,739 / 5,916 |
| Unrelated questions that received an excerpt | 818 / 5,916 | 699 / 5,916 |
| Total conversation memory tokens | 180,110 | 167,626 |
| Median local ranking time | 14.88 µs | 13.46 µs |

The current selector used 6.9% fewer tokens. It recovered more facts and project decisions but missed ten more short intent matches. In the project-chat sample, 216 of 540 unrelated questions still received an excerpt. These results measure retrieval. The selected model can still supply an unsupported answer.

See the [datasets, latency measurements and error breakdown](packages/core/agent-tool-presentation/README.md#project-memory-benchmark).

</details>

### Agents and automations

- **[Agent-to-agent messaging](packages/subagent/tool-subagent-control/README.md).** Agents in separate live chats on the same fi host can ask each other questions and share findings.
- **[Agent Teams](packages/experimental/agent-team-profile/README.md).** Ask a lead agent to split work among named teammates. Track progress on a shared task board.
- **[Automations](docs/user/guide/schedule.md).** Schedule one-time or recurring follow-ups in a chat. Try “Remind me to review open issues every Monday at 9 AM.”

Turn on **Agent Teams** or **Automation tasks** under **Plugins → Experimental plugins**. Keep fi running for on-time reminders.

### Plugins and app control

- **[Claude Code and Codex plugins](packages/extensions/plugin-compat/README.md).** Download plugins directly from **Plugins → Plugin repositories**. Start a new chat to use skills from both catalogs together. Imported MCP servers and hooks stay off until you enable them.
- **[DeepSeek Harness plugins](packages/client/ui-plugin-manager/README.md#installing-a-bundle).** Choose **Plugins → Add plugin** to install a compatible bundle by package name, Git URL, or local path.
- **[Native Computer Use](packages/computer-use/cua/README.md).** Inspect controls, read text from part of a window, and verify edits in approved macOS and Windows apps. Choose **Preview window** in chat to watch the work.
- **[Browser Use](#fi-for-chrome).** Keep working in your current tab while fi compares other tabs, fills a draft, or waits for a confirmation. See the [live benchmark](#computer-and-browser-use-benchmark) for timings and completion rates.

<details>
<summary>More tools for coding, research, and design</summary>

- Edit files, run terminal commands, and test changes in an [isolated Git worktree](packages/api/workspace-controller/README.md#managed-worktrees).
- Review each turn’s file changes and [restore supported edits](packages/deliverables/workspace-changes/README.md).
- Choose a [web search provider](packages/fi/web-search-preferences/README.md) independently of your chat model.
- [Generate or edit images](packages/fi/tool-image-generation/README.md) with an eligible Codex, Grok, or Antigravity account.

</details>

<a id="download"></a>

## Get started

1. [Download fi 1.0.5 stable](https://github.com/OJamals/fi/releases/tag/v1.0.5) for macOS, Windows, or Linux and open a project folder.
2. In **Settings → Models**, sign in with a subscription or add an [API key or custom endpoint](docs/user/guide/providers.md).
3. Choose a model beside the message box. Ask “How do I run this project’s tests?” Then switch models and ask “Run them and explain any failures.”

Review [tool permissions](docs/SAFETY.md) before granting access to files, commands, or apps.

<details>
<summary>Installer files and updates</summary>

| Platform | 1.0.5 stable | 1.0.6-beta.1 | Signing |
|---|---|---|---|
| macOS · Apple silicon | [DMG](https://github.com/OJamals/fi/releases/download/v1.0.5/fi-1.0.5-mac-arm64.dmg) | [DMG][beta-mac] | Signed and notarized |
| Windows · x64 | [EXE](https://github.com/OJamals/fi/releases/download/v1.0.5/fi-1.0.5-win-x64-unsigned.exe) | [EXE][beta-win] | Unsigned |
| Linux · x64 | [AppImage](https://github.com/OJamals/fi/releases/download/v1.0.5/fi-1.0.5-linux-x64.AppImage) | — | Unsigned |

On macOS, drag fi into Applications. On Linux, make the AppImage executable. Desktop checks for updates automatically. Stable installations stay on the stable channel. You can also choose **Check for Updates** in the app menu.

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

[Desktop 1.0.6-beta.1](https://github.com/OJamals/fi/releases/tag/v1.0.6-beta.1) includes **fi for Chrome 3.0**. The connector works while another tab is selected or Chrome is minimized. You can leave native Computer Use off.

1. In the updated Desktop app, open **Plugins → Computer Use → fi for Chrome → Set up in Chrome**.
2. At `chrome://extensions`, remove any old side panel version, enable **Developer mode**, choose **Load unpacked** and select the entire `fi-tabs` folder. Use Chrome 116 or later.
3. Keep Desktop running. Open **fi for Chrome** in the toolbar and check for **Connected**. Choose **Assign this tab**, or ask Desktop to find an existing tab by title or site.

The blue **fi** group marks assigned tabs. **Release** ends access without closing a tab. **Pause access** releases all tabs and prevents reconnection until you resume. See the [Chrome guide](apps/desktop/README.md#chrome-connector) for permissions and limitations.

For a draft order, ask fi to choose a shipping option, wait for the updated total, and leave the form unsubmitted. If the page changes during an edit, fi can stop partway through. Ask it to check which fields changed before continuing.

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

<a id="computer-and-browser-use-benchmark"></a>

<details>
<summary>Computer and browser use benchmark</summary>

On December 22, 2026, we ran fi with Gemini 3.5 Flash-Lite through Antigravity on an Apple silicon Mac. The baseline already included the Chrome 3 connector. The final controlled comparison measured the interaction and tool guidance changes together. Each build ran five Chromium workflows and four tasks in a test app on macOS, twice each.

| Workload | Median time, before → after | Accuracy checks passed | Tasks completed |
|---|---:|---:|---:|
| Background Chromium tabs | 10.62 s → 7.20 s | 7/34 → 31/34 | 1/10 → 8/10 |
| Native macOS windows | 9.07 s → 4.33 s | 10/16 → 16/16 | 4/8 → 8/8 |
| Combined | 10.49 s → 6.43 s | 17/50 → 47/50 | 5/18 → 16/18 |

Checks covered individual answers and the resulting page or app state. Completion also required following the task instructions, such as using an existing tab. Times run from CLI launch to the final response and include failed attempts. Only five pairs finished on both builds. Baseline browser completion varied from 1/10 to 6/10 across runs, so the timings are specific to this sample.

Separate trials on Books to Scrape, the Selenium web form, and TextEdit included follow-up fixes. Across those trials, completion rose from 2/12 to 8/12. Both builds failed the original form question because the connector withholds input values. A follow-up asked about visible link text instead.

Across all 84 browser attempts, Chromium recorded zero tab activations and the foreground drafts stayed intact. The tests used isolated headless profiles with focus emulation disabled. They did not exercise a personal Chrome profile, a physically minimized window, or Windows desktop apps.

</details>

<a id="run"></a>

## Run from source

Install Node.js `^22.19.0 || >=24.0.0` and pnpm `11.7.0`. To build the beta, check out the [1.0.6-beta.1 release tag](https://github.com/OJamals/fi/tree/v1.0.6-beta.1).

```sh
git clone --depth 1 --branch v1.0.6-beta.1 https://github.com/OJamals/fi.git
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
