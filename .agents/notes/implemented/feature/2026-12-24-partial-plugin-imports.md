# Agent Note: Partial imports of Claude and Codex plugins

Status: implemented

## Problem

The scanner rejected a whole plugin when one part used a setting fi did not know. Of 162 plugins measured from the Claude and Codex catalogs in December 2026, 120 could be installed. The rejected ones included Gmail, Notion and Figma, whose skills fi could already run. Three causes covered most of them: a server that names a value the person must supply, sign-in details in the server declaration, and plugins made only of Claude commands or agents.

## Decision

The [scanner](../../../../packages/extensions/plugin-compat/README.md) decides per component. A skill, server or hook that fi cannot run is listed with a reason and has no switch. The rest of the plugin installs. Settings that change nothing about safety, such as a skill's `allowed-tools`, are ignored and named on the component's row. Unsafe paths, unreadable manifests and exceeded limits still reject the plugin.

A `${NAME}` reference in a server declaration becomes a question for the person. The answer is stored with the server in the private registry. fi does not read the Host's environment for it. A plugin chooses both the variable name and the address that receives it, so reading the environment would let a plugin collect any key stored there.

Google's servers do not allow automatic client registration. The person registers an OAuth client and enters its ID and secret. fi uses the publisher's scopes and fixed redirect port, and renews tokens when a session starts or a connection is tested.

A Claude command becomes a skill that only a person can run. Commands are written as replies to a person's input, and many publish, commit or send something. An agent becomes a skill the model can load, with instructions to delegate it to a subagent. Both reuse the existing skill registry, approval rules and session log.

With these rules 145 of the 162 plugins can be installed, and every plugin that installed before still does. Twelve of the others only configure a language server and install since fi [runs those servers](2026-12-25-plugin-language-servers.md). The remaining five only name a ChatGPT connector.

## Alternatives considered

**Accepting any unknown setting** would install more servers. fi refuses unknown transports and authentication kinds, because a server that starts without them fails later with a less useful message or connects without the protection its publisher expected.

**Reading `${NAME}` from the environment**, as Claude Code does, saves typing. It exposes unrelated credentials for the reason given above.

**A shared fi OAuth client for Google** would remove a setup step. It would need Google's verification for restricted Gmail scopes and would make every installation depend on one client.

**Mounting agents as subagent presets** would allow fi to enforce their tool lists. Claude tool names do not map to fi's tools, so an enforced list could leave an agent without the tools it needs. The list is passed on as advice.

## Consequences

An installed plugin can work only in part, so its page names what is missing. Being installable does not mean that a person can sign in: publishers may limit which clients they accept. Registries saved by this version contain fields that older fi versions reject. Plugins installed earlier keep working and gain their commands and agents after an update from disk.
