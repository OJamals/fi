---
description: "Optional agent picker, read-only composition viewer and default selection for custom Web profiles."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-agent-preset

English | [中文](README.zh.md)

## Summary

Custom Web profiles can enable `ui-agent-preset` and set `agent-preset-registry.config.allowSelectedDefault` to `true` to choose an agent preset, inspect its configuration and change the new-chat default. The shipped Web and Desktop profiles use automatic tool selection and leave this plugin disabled.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Choose **View configuration** on a preset card to inspect its declared plugins and `!!js` conditions as read-only YAML. A failed declaration remains readable alongside its diagnostic. Escape closes the viewer and restores focus to the card. Leaving Settings clears the viewer and prevents late responses from reopening it.

With Coding Tools enabled, choosing a healthy default also updates the blank session on the new-task page. With Coding Tools off, the picker disappears and Settings still saves the default for future sessions. An existing blank session keeps its preset. The Creator action appears only when a custom profile declares `cordis` and can start a conversation.

Recognized preset IDs offer mode details and usage examples in a read-only dialog. Its tabs preserve each page's scroll position; closing returns focus to the opening action. Help does not change the new-task default. The default badge replaces the card's group badge, and the preset id appears beside the title. Guide copy and examples belong to this package.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`agentPresets/list` supplies the roster and marks the current default, and `agentPresets/read` one declaration's YAML for the viewer; default changes write the `agent-preset-registry` settings namespace. The picker, blank-session synchronization and read-only session label use recorded preset identities. Connection resets and settings updates refresh the roster.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Scope](../../core/scope/README.md) — Registration isolation.
- [Agent](../../core/agent/README.md) — Session runtime.
- [Cordis](../../../docs/cordis-primer.md) — Plugin configuration and lifecycle.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the selected preset, whose plugins own model-visible capabilities.

#### KV Cache effect

Selection changes affect only later tasks; existing plugins and prompts remain unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The configuration viewer is read-only. Declare or override a preset through a bundle patch with its complete child plugin list.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published; the Host registry owns state, and component tests cover client presentation and selection.
