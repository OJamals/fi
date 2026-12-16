<a id="fi"></a>

<div align="center">

<img src="apps/web/public/fi-logo.png" alt="fi" width="72">

# One chat for your AI subscriptions

Use Claude, ChatGPT, Grok, Kiro, and more in one open-source desktop app.<br>fi preserves conversation context when you switch models.

[Download fi](https://github.com/OJamals/fi/releases/latest) · [Get started](#get-started) · [Supported providers](#supported-providers) · [Run from source](#run-from-source)

[![Latest release](https://img.shields.io/github/v/release/OJamals/fi?label=release)](https://github.com/OJamals/fi/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE) [![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey)](#download)

</div>

## Features

- **Universal plugin compatibility.** Browse the [DeepSeek Harness plugin library](https://github.com/topics/dsh-plugin) or import your favorite [Claude Code or Codex plugin](packages/extensions/plugin-compat/README.md) for plug-and-play access to its skills. MCP servers and hooks require separate approval.
- **[Computer Use](https://github.com/OJamals/fi/blob/v1.0.4/packages/computer-use/cua/README.md).** Let an agent click, type, and navigate in the macOS or Windows apps you approve.
- **[Agents and subagents](https://github.com/OJamals/fi/blob/v1.0.4/packages/client/ui-settings-subagent/README.md).** Choose models from different subscriptions for your main agent and its subagents.
- **[Custom web search](packages/fi/web-search-preferences/README.md).** Use Exa, Brave Search, Bing, or another search provider independently of your chat model.
- **[Automated Cordis agent preset generation](packages/preset/agent-preset/README.md).** Describe what you want an agent to do. fi generates a reusable preset with tools and instructions.

<a id="download"></a>

## Get started

1. [Install fi](https://github.com/OJamals/fi/releases/latest) on macOS, Windows, or Linux and open a project folder.
2. Go to **Settings → Models** to sign in with your subscriptions or add an [API key](docs/user/guide/providers.md).
3. Select a model and start a chat. Switch models between messages using the picker beside the send button.

Review [tool permissions](docs/SAFETY.md) before granting access to your files or apps.

<details>
<summary>Download options</summary>

| Platform | File | Signing |
|---|---|---|
| macOS · Apple Silicon | `fi-<version>-mac-arm64.dmg` | Signed and notarized |
| Windows · x64 | `fi-<version>-win-x64-unsigned.exe` | Unsigned |
| Linux · x64 | `fi-<version>-linux-x64.AppImage` | Unsigned |

On macOS, drag fi into Applications. On Linux, make the AppImage executable.

</details>

<a id="supported-providers"></a>

<details>
<summary>Supported providers</summary>

| Provider | Sign-in method |
|---|---|
| Claude, ChatGPT (Codex), Grok | [Subscription](packages/fi/client-ui-model-signin/README.md) |
| GitHub Copilot, Cursor, Kiro, Cline Free and Pass | [Browser, device, or account key](packages/fi/llm-subscriptions/README.md) |
| Antigravity | [Google account](packages/fi/llm-antigravity/README.md) |
| OpenCode Console | [Console account](packages/fi/llm-opencode/README.md) |
| Ollama Cloud | [Device approval](packages/fi/llm-ollama/README.md) |

Each provider sets its own model access, usage limits, and pricing.

</details>

<a id="redesign-challenge"></a>

<details>
<summary>Compare two page redesigns in fi</summary>

Claude Code and Codex ran in separate fi terminals with the [same page](examples/night-shift/index.html) and [prompt](examples/night-shift/prompt.txt). [Download both redesigns](https://github.com/OJamals/fi/raw/refs/heads/fi-readme-assets/2026-12-15/night-shift.zip) to compare them locally.

![The original page and the two redesigns](https://raw.githubusercontent.com/OJamals/fi/refs/heads/fi-readme-assets/2026-12-15/night-shift.gif)

</details>

<a id="run"></a>

## Run from source

Install Node.js `^22.19.0 || >=24.0.0` and pnpm `11.7.0`.

```sh
git clone https://github.com/OJamals/fi.git
cd fi
pnpm install
pnpm run dev:desktop
```

For the web app, run `pnpm run dev:web`. See the [development guide](docs/development.md) for build and test instructions.

## Contributing

[Report a bug](https://github.com/OJamals/fi/issues/new?template=bug.md) or read the [contribution guide](.github/CONTRIBUTING.md).

## License

fi is available under the [MIT license](LICENSE). It builds on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and [Cordis](https://github.com/cordiverse/cordis). See the [third-party notices](docs/THIRD_PARTY_NOTICES.md).
