---
description: "The agent-plane presentation selector for users and maintainers choosing, configuring, or debugging which form of its tools an agent preset's models see."
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-tool-presentation

English | [中文](README.zh.md)

## Summary

Web and Desktop use this plugin to generate tool guidance for the current task, project and relevant history. The [agent preset](../../preset/agent-preset-registry/README.md) controls how tools appear to the model. Custom profiles can choose a presentation per composition. Tool permissions apply independently.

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

Set `mode` explicitly on the presentation row. Compositions without this row inherit the [tool registry](../tools/README.md) default. The example below enables task-based selection. Add project markers and a history limit to enable project recall.

### Add the row to a preset

```yaml
- name: '@deepseek-ai/dsh-agent-tool-presentation'
  inject: [ptcRuntime, sessionProjections]
  config:
    mode: ptc
    adaptive: true
```

| Field | Plugin default | Web and Desktop | Purpose |
|---|---|---|---|
| `mode` | required | `ptc` | `native` exposes individual schemas, `ptc` exposes `run_code` and a generated SDK, and `both` provides both forms. |
| `adaptive` | off | on | Selects documentation for the task. Requires `ptc` and session projections. |
| `projectMarkers` | empty | [Configured names](../../bundle/web-app/presets/ptc.patch.yml) | At least one entry in the working directory must match for recall. |
| `requestWindow` | 2 | 6 | Maximum human requests checked for a continuation, including the current input. |
| `memorySessions` | 0 | 5 | Maximum other chats considered in workspace order. Zero disables history recall. |
| `memoryEvents` | 256 | 256 | Maximum events examined from the end of each chat. |
| `learnedTools` | 2 | 2 | Maximum additional read-only tool declarations selected from past outcomes. |

To keep task-based selection and disable recall, set `config.memorySessions` to `0` on the `tool-presentation` row inside the complete `preset-ptc` configuration. [Bundle patches](../../bundle/web-app/README.md#understand-the-implementation) replace the whole row configuration. Start a new chat to use the revised composition.

Session Query reads chats attached to the same registered project folder, excluding archived, deleted, seeded and child histories. A cold read can require loading a whole log. Recall needs no extra database or model call. The [project memory guide](../../../docs/agent-presets.md) covers supported preferences and resets.

The selector adapts [Hindsight’s reciprocal rank fusion](https://github.com/hindsightai/hindsight/blob/main/hindsight-api-slim/hindsight_api/engine/search/fusion.py) to local sessions. It ranks related tasks by topic overlap and recency, then adds the reciprocal ranks. Each completed task contributes one outcome per binding. A later failure suppresses older successes. Only visible read-only bindings can earn additional declarations.

The selector checks claimed human input first. Only short continuations reuse the latest substantive task within the window. A new task replaces the earlier guidance.

Project checks read entry metadata only. A single recognized lockfile identifies the package manager unless the user names one. Without a project marker, selection uses the conversation alone. Automatic produces one system prompt and reuses the selection across tool steps. Tool permissions and approvals remain unchanged.

When Desktop connects to Chrome, the selector includes Chrome instructions for tab operations and requests to open or interact with a URL. A successful tab operation lets the same agent reuse those instructions for follow-ups such as “click Save” while the tool stays registered. A Chrome error, a release or a Computer Use call clears this hint. The selector stores no tab content. Requests for another browser or desktop actions such as hovering use Computer Use instructions when available. Public research selects web tools. Searching inside open tabs or scrolling to read earlier messages alone selects neither public search nor file inspection. The selector ignores text after the Chrome attachment marker.

Adaptive PTC exposes one top-level tool, `run_code`. Its SDK includes `describe_tool` and the skill loader when available. Other visible bindings appear by name until relevant. Calling `tools.describe_tool({name})` within a program returns the binding’s description and input and output schemas. Returning that value from the program records it in the session. Restrictions and approvals apply to the underlying call.

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-agent-tool-presentation) is the exhaustive source for every accepted field. `mode` is required rather than defaulted because a preset without this row inherits the deployment default.

### What PTC mode requires

The `ptc` and `both` modes require a registered SDK renderer for the runtime language. Web and Desktop use the [Node runtime](../../ptc-runtime/ptc-runtime-node/README.md) for TypeScript. `dsh-tools` includes TypeScript and Python renderers.

### One presentation per agent

One agent declares one presentation. A second declaration in the same composition is refused rather than merged: two answers to "which form does the model see" is a contradiction, not an override.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the package realizes the behavior above; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

The tool registry cannot move into a preset: its consumers are all host-plane — the agent loop reads its scheduler, the API proxy reads its presenters, and every tool plugin registers into it — and a service only moves down when all of its consumers move with it. What a preset can own is the presentation of that registry. `ctx.tools.presentAs()` declares it for the mounting scope, which is the preset's standing mount, so the declaration covers every agent joined to that preset and a PTC mode preset runs beside native ones in one process. One row per composition, not one per session.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `mode` config, `apply` wiring `ctx.tools.presentAs` for the mounting scope |
| [`src/adaptive.ts`](src/adaptive.ts) | Resolves the current task and provides on-demand documentation. |
| [`src/selection.ts`](src/selection.ts) | Matches project and task signals to SDK declarations. |
| [`src/memory.ts`](src/memory.ts) | Resolves workspace preferences and ranks tool outcomes for related tasks. |
| — | No runtime invariant companion is published because the tools registry owns visibility and dispatch. This plugin derives its selection from the registry, the session and project markers without storing a separate tool list. |

### Behavior notes

Web and Desktop declare `ptcRuntime` and `sessionProjections` on the `tool-presentation` entry so the registry can report missing services at activation. A custom `native` entry needs no PTC runtime.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

The package-level contract is enough for most consumers; read these when you need the surrounding domain.

- [tools package](../tools/README.md) — the tool presentation modes and `presentAs` API.
- [agent-presets package](../../preset/agent-preset-registry/README.md) — how presets compose agents and their standing mounts.
- [Node ptc-runtime package](../../ptc-runtime/ptc-runtime-node/README.md) — the TypeScript runtime a PTC mode needs.
- [PTC mode executor-collapse note](../../../.agents/notes/implemented/bug-fix/2026-08-07-ptc-executor-collapse.md) — why the announced and callable surfaces stay the same.
- [Core group map](../README.md) — how the core packages compose.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the logged system prompt, the model receives the selected SDK declarations, any project hints and, for Chrome or desktop tasks in TypeScript, an example `run_code` body that calls an available tool directly.

#### KV Cache effect

The wire tool stays fixed. Changes to the declarations or project hints can reduce prefix reuse. The same selection and schemas produce stable SDK text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this row needs special care. They are current package constraints, not a task backlog.

- **The runtime stays host-plane** — a preset can select PTC mode but cannot supply the TypeScript runtime it needs; a deployment that composes none can compose no PTC preset.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
