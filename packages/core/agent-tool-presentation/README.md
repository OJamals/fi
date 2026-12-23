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
  - [Project memory benchmark](#project-memory-benchmark)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Set `mode` explicitly on the presentation row. Compositions without this row inherit the [tool registry](../tools/README.md) default. The example below enables task-based selection. To share preferences in a registered folder, enable `workspacePreferences` and set `memorySessions` above zero. Add a positive `semanticMemoryBytes` budget for conversation recall. Project markers enable tool learning.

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
| `projectMarkers` | empty | [Configured names](../../bundle/web-app/presets/ptc.patch.yml) | A matching entry enables tool learning and code project guidance. |
| `requestWindow` | 2 | 6 | Maximum human requests checked for a continuation, including the current input. |
| `workspacePreferences` | off | on | Use live and checkpointed choices across eligible chats, including projects without code markers. |
| `semanticMemoryBytes` | 0 | 768 | Maximum UTF-8 bytes for the complete conversation section. Zero disables indexing and retrieval. Requires adaptive workspace preferences and a positive session budget. |
| `semanticMemoryItems` | 2 | 2 | Maximum exchanges in a recap or multi-part request. A focused request gets at most one. |
| `semanticMemoryCandidates` | 24 | 24 | Maximum candidates for word comparisons on a miss. Accepts 1 to 128. |
| `semanticMemoryThreshold` | 0.4 | 0.4 | Minimum similarity before ambiguity checks. Matching more than half the query terms also qualifies in the first search. |
| `memorySessions` | 0 | 5 | Maximum other logs read in workspace order for tool outcomes or missing checkpoints. Zero disables all recall. |
| `memoryEvents` | 256 | 256 | Maximum events per log for tool learning and fallback reads. Checkpointed preferences survive this window. |
| `learnedTools` | 2 | 2 | Maximum additional read-only tool declarations selected from past outcomes. |

To keep task-based selection and disable recall, set `config.memorySessions` to `0` on the `tool-presentation` row inside the complete `preset-ptc` configuration. [Bundle patches](../../bundle/web-app/README.md#understand-the-implementation) replace the whole row configuration. Start a new chat to use the revised composition.

Automatic checks membership in the registered project before and after reading history. It excludes archived, deleted, seeded and child chats. The host projection keeps the last explicit choice in each category, the most recent reset and the position of the last eligible tool use. Pending changes remain private until a turn completes successfully. The [project memory guide](../../../docs/agent-presets.md) covers supported choices and resets.

Automatic checks project markers while reading live projections or validated local [checkpoints](../../session/session-projection-cache/README.md). It waits for the marker check before opening logs for tool evidence. With a checkpoint, a chat without relevant tool activity requires no log read. A missing or incompatible checkpoint falls back to a bounded event window. Automatic reuses those embeddings while Session Query retains the same immutable log revision. Session Query may load an entire cold log to supply that window. Recall needs no extra database or provider call.

### How conversation recall works

With semantic recall enabled, Automatic loads [Potion Base 8M](https://huggingface.co/minishlab/potion-base-8M) from the installed [mini-semantic-search](https://www.npmjs.com/package/mini-semantic-search) package. The conversation projection stores short user and final assistant text with a compact vector per completed exchange. For a direct user decision, the index keeps the decision alone so an acknowledgment cannot dilute the match. The host expands common English phrases in the search query before comparing one vector against eligible exchanges. For example, “sign in” adds authentication as a search term. Only the original words earn an exact match. The host favors explicit decisions and suppresses repeated subjects. Expansions never enter stored excerpts or the prompt. The [project memory guide](../../../docs/agent-presets.md#what-the-model-receives) describes retention, provider visibility and opt-out.

For a focused request, the selector omits competing weak answers with scores within 10% of the leader. Longer requests need stronger evidence when fewer than two words match. A repeated copy of the leading exchange does not count as a competitor. When the user repeats a question verbatim, the prompt can quote just the prior reply.

For a question with up to eight topical terms and no direct match, the selector checks a shortlist against a local index of 53,264 English words. It looks for independent support beyond the strongest word pair. Other evidence includes matches across several topics, the expected answer type and distinct words supporting each topic. A question and excerpt with more than 32 possible term pairs require a direct match. An earlier question without a saved reply needs a score close to the direct threshold. These limits reduce accidental matches and comparison time. The second search returns at most one exchange.

The [generator](scripts/build-relations.py) combines Potion Base, [Potion Retrieval 32M](https://huggingface.co/minishlab/potion-retrieval-32M) and [MiniLM](https://huggingface.co/Xenova/all-MiniLM-L6-v2) using public vocabulary. The [model notice](models/NOTICE.txt) lists the inputs and regeneration procedure. The host verifies and loads the packaged index once per module. The local encoder and checkpoints stay compatible with earlier chats.

### Tool selection

The selector adapts [Hindsight’s reciprocal rank fusion](https://github.com/hindsightai/hindsight/blob/main/hindsight-api-slim/hindsight_api/engine/search/fusion.py) to local sessions. It ranks related tasks by topic overlap and recency, then adds the reciprocal ranks. Each completed task contributes one outcome per binding. A later failure suppresses older successes. Only visible read-only bindings can earn additional declarations.

The selector checks claimed human input first. Only short continuations reuse the latest substantive task within the window. A new task replaces the earlier guidance.

Project checks read entry metadata only. A single recognized lockfile identifies the package manager unless the user names one. Automatic reuses the selection across steps of one request while Chrome activity and the visible tool names stay the same. A new message refreshes the selection even when the user repeats the same words. Tool permissions and approvals remain unchanged.

When Desktop connects to Chrome, the selector includes Chrome instructions for tab operations and requests to open or interact with a URL. A successful tab operation lets the same agent reuse those instructions for follow-ups such as “click Save” while the tool stays registered. A Chrome error, a release or a Computer Use call clears this hint. The selector stores no tab content. Requests for another browser or desktop actions such as hovering use Computer Use instructions when available. Public research selects web tools. Searching inside open tabs or scrolling to read earlier messages alone selects neither public search nor file inspection. The selector ignores text after the Chrome attachment marker.

Adaptive PTC exposes one top-level tool, `run_code`. Its SDK includes `describe_tool` and the skill loader when available. Other visible bindings appear by name until relevant. Calling `tools.describe_tool({name})` within a program returns the binding’s description and input and output schemas. Returning that value from the program records it in the session. Restrictions and approvals apply to the underlying call.

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-agent-tool-presentation) is the exhaustive source for every accepted field. `mode` is required rather than defaulted because a preset without this row inherits the deployment default.

### Project memory benchmark

The comparison uses the earlier development selector and the selector in `1.0.6-beta.1`. Both had a 768-byte conversation budget. The earlier selector already supported semantic recall. Desktop 1.0.5 shared structured preferences and tool guidance only.

| Held-out workload | Target retrieved | Unrelated requests with a result | Answerable requests with only wrong results | Incorrect excerpts in total |
|---|---:|---:|---:|---:|
| Factual questions | 369 → 376 of 400 | 151 → 30 of 400 | 12 → 1 | 174 → 33 |
| Short requests | 238 → 239 of 400 | 87 → 89 of 400 | 14 → 24 | 177 → 117 |
| Combined | 607 → 615 of 800 | 238 → 119 of 800 | 26 → 25 | 351 → 150 |

Each arrow runs from the earlier selector to the beta. A hit means the prompt included the assigned target. An incorrect excerpt counts even when the target also appeared. Short requests remain difficult. The beta included fewer extra excerpts but returned only incorrect matches for ten more answerable short requests.

**Sample.** Each dataset supplied 25 groups of 16 synthetic memories, 16 questions with one assigned target and 16 questions from absent topics or intents. We excluded prompts and passages from development and the first public sample before drawing the held-out set with seed `88617`. The normal conversation filters excluded four targets, which count as misses. The selector saw no labels.

- [SQuAD 1.1](https://rajpurkar.github.io/SQuAD-explorer/) paired a development question of at least seven words with a 60–210 character sentence containing the annotated answer.
- [CLINC150](https://github.com/clinc/oos-eval) paired a test request with a different training utterance of the same intent. The score measures intent matching. A similar request may contain no answer.

**Context.** Across all 1,600 requests the conversation section, including separators and instructions, fell from 147,941 to 110,344 UTF-8 bytes and from 30,932 to 23,589 tokens with `o200k_base`. These figures exclude the rest of the prompt. The local word index grew from 4.09 to 11.65 MB. Median index load time across six fresh processes per build was 10.54 ms and 10.22 ms respectively.

| Warm operation on macOS with Node.js 24.16.0 | Median | 95th percentile |
|---|---:|---:|
| Rank factual questions | 38.58 → 25.46 µs | 327.13 → 41.67 µs |
| Rank short requests | 14.04 → 12.71 µs | 44.54 → 25.63 µs |
| Assemble the entire Web prompt | 2.24 → 2.19 ms | 3.35 → 3.26 ms |

**Timing.** Ranking used six timed passes per selector after warmup. Prompt assembly used four fresh Automatic profiles per build, each with five closed chats of 75 synthetic turns. The 316 warm prompts per build alternated between a direct and an indirect question. Neither build opened a historical transcript in that test. The measurements exclude model inference and cannot predict latency on other devices.

**Regression checks.** The separate development set went from 90 to 100 hits on 100 answerable questions and from one to zero false matches on 60 unrelated requests. All ten earlier misses matched without adding rules for those questions. The [selector tests](tests/semantic.spec.ts) cover ranking, ambiguity and context limits. The [Web preset tests](../../../apps/cli/tests/web-agent-presets.e2e.ts) exercise restarts, corrections and project isolation. These tests use fixed examples separate from the held-out evaluation.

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
| [`src/conversations.ts`](src/conversations.ts) | Records short completed exchanges and their local vectors. |
| [`src/relations.ts`](src/relations.ts) | Checks word associations and independent evidence for short questions. |
| [`src/semantic.ts`](src/semantic.ts) | Ranks related exchanges and bounds the quoted context. |
| [`src/preferences.ts`](src/preferences.ts) | Folds supported choices into a host-only session checkpoint. |
| — | No runtime invariant companion is published because the tools registry owns visibility and dispatch. This plugin derives its selection from the registry, the session and project markers without storing a separate tool list. |

### Behavior notes

Web and Desktop declare `ptcRuntime`, `sessionProjections`, `workspaceRegistry`, `sessions`, `sessionProjectionCache` and `sessionQuery` on the `tool-presentation` entry so the registry can report missing services at activation. A custom `native` entry needs no PTC runtime.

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

Indirectly, through the logged system prompt, the model receives the selected SDK declarations, project hints, bounded excerpts of relevant project chats and, for Chrome or desktop tasks in TypeScript, an example `run_code` body that calls an available tool directly.

#### KV Cache effect

The wire tool stays fixed. Changes to declarations, excerpts or project hints can reduce prefix reuse. The same selection and schemas produce stable SDK text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this row needs special care. They are current package constraints, not a task backlog.

- Semantic matches are approximate. The model favors English. Similar topics can produce false matches, and a decision outside the retained exchanges may be missed.
- A failed or interrupted checkpoint write can leave a cold preference stale. A chat outside the fallback window needs a compatible checkpoint or a new completed request before it contributes preferences.
- **The runtime stays host-plane** — a preset can select PTC mode but cannot supply the TypeScript runtime it needs; a deployment that composes none can compose no PTC preset.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
