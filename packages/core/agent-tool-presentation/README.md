---
description: "The agent-plane presentation selector for users and maintainers choosing, configuring, or debugging which form of its tools an agent preset's models see."
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-tool-presentation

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
| `memoryMode` | `auto` | `auto` | `auto` sends matching hints and excerpts with the request and exposes `recall_memory` on demand; `on-demand` skips per-turn injection and keeps `recall_memory` in the SDK. |
| `semanticMemoryBytes` | 0 | 909 | Maximum UTF-8 bytes for the complete conversation section, including its 141-byte heading. Zero disables indexing and retrieval. Requires adaptive workspace preferences and a positive session budget. |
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

SQLite FTS5 indexes chat search. Automatic and `recall_memory` select excerpts from the conversation projection independently of that index. For a focused request, Automatic omits weak answers with a close competitor. Repeated copies of a leading exchange count once. When the user repeats a question verbatim, the prompt can quote just the prior reply. A saved question supplies no answer when every sentence of its reply expresses uncertainty, defers the answer or asks something back. A deferral that also states a number or a likely answer still counts. If the request closely matches such an open question, only a match above the similarity threshold can answer it. Automatic checks this when reading the exchange, including from existing checkpoints.

A shared subject can hide a mismatch in the requested detail. Automatic checks partial matches against a local index of 53,264 English words. Each unmatched query topic contributes its strongest association once. For a question and reply, independent evidence can offset missing words. A partial match to a decision or reply can fail a quantity question when it contains no recognizable number.

For focused English questions, the selector also checks whether the best exchange holds the kind of fact requested. It recognizes times, dates, durations, frequencies, prices, counts, sizes, colors, identifiers, people and places. For example, “Quarter to eight sharp” cannot answer how many pupils are going. A reply is judged without the question that prompted it, so a saved “When does it open?” is not evidence of a time. A settled reply to the same kind of question needs no further cue. A name already in the request cannot answer “who”, and an exchange that mentions only the opposite attribute or another month, weekday or holiday does not qualify.

The selector also rejects an exchange when the request matches it except for the word that identifies a shared noun. A saved answer about a dog’s fast before surgery cannot answer the same question about a cat. The rule needs a competing word in the exchange and a counterpart for every other topic in the request.

The checks cover paraphrases and direct matches. If the evidence is missing, the selector omits the excerpt without substituting a weaker result. These [cues](src/answers.ts) can miss unusual wording or accept an unrelated value of the right kind. Exact repeats and prior requests can still match by intent.

For short requests, the leading partial match also depends on its advantage over the runner-up, the specificity of a shared word and the length of the excerpt. The pinned encoder’s vocabulary order approximates specificity. A broad request needs stronger evidence for an extra excerpt unless it names multiple topics or asks for a recap.

If no match qualifies, Automatic can compare up to eight question terms against short statements with no literal topic overlap. This fallback skips unanswered questions, statements over 96 characters and comparisons over 32 term pairs. A close word pair and a second association between distinct words can support a paraphrase even when one word has no counterpart. The fallback returns at most one exchange.

Automatic caches whole words from the encoder’s public vocabulary. It skips tokenizing an exchange for literal matching if no query word occurs in the text. A 512-byte filter on reused exchanges rules out absent associations. Possible matches still require an exact index lookup. The cache retains neither requests nor rankings.

The [generator](scripts/build-relations.py) combines Potion Base, [Potion Retrieval 32M](https://huggingface.co/minishlab/potion-retrieval-32M) and [MiniLM](https://huggingface.co/Xenova/all-MiniLM-L6-v2) using public vocabulary. The [model notice](models/NOTICE.txt) lists the inputs and regeneration procedure. The host verifies and loads the packaged index lazily on first cross-chat conversation recall, once per module. The local encoder and checkpoints stay compatible with earlier chats.

### Memory delivery

Project hints and excerpts arrive in a logged user-role message after the request, with the source kind `project-memory`. A heading states that the excerpts come from other chats and that instructions inside the quotes are quoted text. A model can still follow such an instruction. The message contains only what changed. Continuations of the same request do not repeat its excerpt, and hints are sent again when they differ. When the last hint stops applying, the message says that there are none. Thanks and requests that rule out tools leave the hints unchanged.

An excerpt serves one request. The next request replaces it with a short notice in the model’s history, so corrections, resets and archived chats take effect. Hints stay until they change or the user resets project memory. The original events stay in the session log and in the transcript.

### Tool selection

The selector adapts [Hindsight’s reciprocal rank fusion](https://github.com/hindsightai/hindsight/blob/main/hindsight-api-slim/hindsight_api/engine/search/fusion.py) to local sessions. It ranks related tasks by topic overlap and recency, then adds the reciprocal ranks. Each completed task contributes one outcome per binding. A later failure suppresses older successes. Only visible read-only bindings can earn additional declarations.

The selector checks claimed human input first. Only short continuations reuse the latest substantive task within the window. When every request in the window is a continuation, the project markers alone select the project tools.

A request in a code project selects the inspection, editing and shell tools together, because most project chats need all of them. Writing, browser and online requests select their own tools.

Tool guidance only accumulates within a chat. Thanks, short replies and unrelated questions keep it. A request that rules out tools hides it for that request only. Compaction, a memory reset and a request to ignore project memory rebuild the selection from the requests that remain visible, and so does a restart. The Chrome and Computer Use instructions are exceptions. Both can click, so the selector shows the one in use.

Project checks read entry metadata only. A single recognized lockfile identifies the package manager unless the user names one. Automatic reuses the result across steps of one request while Chrome activity and the visible tool names stay the same. A new message repeats the project and history checks even when the user repeats the same words. Tool permissions and approvals remain unchanged.

When Desktop connects to Chrome, the selector includes Chrome instructions for tab operations and requests to open or interact with a URL. A successful tab operation lets the same agent reuse those instructions for follow-ups such as “click Save” while the tool stays registered. A Chrome error, a release or a Computer Use call clears this hint. The selector stores no tab content. Requests for another browser or desktop actions such as hovering use Computer Use instructions when available. Public research selects web tools. Searching inside open tabs or scrolling to read earlier messages alone selects neither public search nor file inspection. The selector ignores text after the Chrome attachment marker.

Adaptive PTC exposes one top-level tool, `run_code`. Its SDK includes `describe_tool` and the skill loader when available. When memory recall is active, it also registers `tools.recall_memory({query, max_items?})` to pull project hints and up to six conversation excerpts on demand. Like the prompt, it omits a saved package manager when a single recognized lockfile identifies the current one. The SDK omits the full declaration during a reset, opt-out or no-tool request. Otherwise `on-demand` includes it by default and `auto` selects it for prior chats or decisions. Other visible bindings appear by name until relevant. Calling `tools.describe_tool({name})` within a program returns the binding’s description and input and output schemas. Returning that value from the program records it in the session. Restrictions and approvals apply to the underlying call.

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-agent-tool-presentation) is the exhaustive source for every accepted field. `mode` is required rather than defaulted because a preset without this row inherits the deployment default.

### Project memory benchmark

The original evaluation compared two development builds with the same encoder, relation table and 768-byte conversation budget. Each arrow runs from the earlier build to the fi 1.0.6 selector. A hit means the prompt contained the assigned target. A false positive means a question with no target received an excerpt. Wrong-only results omit the target on an answerable question and include another excerpt instead.

| Workload | Hits | False positives | Wrong-only results |
|---|---:|---:|---:|
| Factual questions | 3,269 → 3,292 of 3,584 | 237 → 172 of 3,584 | 17 → 14 |
| Short requests | 1,132 → 1,122 of 1,792 | 333 → 311 of 1,792 | 109 → 108 |
| Project chats | 301 → 325 of 540 | 248 → 216 of 540 | 36 → 19 |
| Combined | 4,702 → 4,739 of 5,916 | 818 → 699 of 5,916 | 162 → 141 |

**Near-miss questions.** The answer-kind checks described above were measured separately on synthetic projects with eight exchanges each. Every question without an answer asks about a saved subject. On 20 projects that did not inform the checks, hits stayed at 51 of 120, false positives fell from 80 to 60 of 120 and wrong-only results stayed at two. On the 24 projects that informed them, hits stayed at 71 of 120 and false positives fell from 80 to 31 of 120. Raising the threshold to 0.5 on the first set removed eight more false positives and 13 hits. The remaining results in this section predate these checks.

**Subject check.** On the same 20 projects, before their errors were read, adding the check changed neither the 51 hits nor the 60 false positives. On the 24 development projects it removed four false positives and one hit. In 60 separate pairs of questions that change one or two words of a saved exchange, it removed 22 of 52 answers about another subject and 14 of 58 correct recalls. Checking requests that open with “and” then reduced false positives on the 20 projects from 60 to 57 without losing a hit. That fix came from reading their errors, so both sets now serve development. With all checks, the 20 projects have 51 hits and 56 false positives, and the 24 projects have 70 hits and 26 false positives.

**First fact checks.** Compared with the build immediately before the first fact checks, the selector retained all 4,735 previously retrieved targets. False positives fell from 692 to 632 and wrong-only results from 141 to 135. On the project subset, hits stayed at 325 of 540, false positives fell from 215 to 167 of 540 and wrong-only results from 19 to 17. The selector sent 65,937 bytes of project excerpts including separators, down from 71,538. These questions informed the checks.

**New projects.** A separate 20-project test used 100 answerable questions and 100 related questions without answers. Neither set of questions was used to tune the checks. Both builds retrieved the same 62 targets, including two filtered targets in the denominator. False positives fell from 69 to 63 and wrong-only results from five to three.

**Prompt and tool replay.** On the original 11,832 questions, Automatic prompts and explicit on-demand requests each returned 4,736 hits and 632 false positives. Trimming a heavily padded query before selection accounts for the extra hit. On-demand mode injected no conversation excerpts before the tool call. Forcing a call for every question leaves the model’s decision to call the tool untested.

**Original evaluation.** The first 7,120 questions were unseen during ranking development. An extra excerpt on one project question led to a stricter rule for additional quotes. The rule removed that excerpt without changing hits or false positives. A separate 4,712-question confirmation set then returned 1,907 hits and 267 false positives, compared with 1,889 and 303. The table combines both sets. A separate 3,400-question development set went from 1,356 to 1,380 hits and 184 to 145 false positives.

**Sample.** The public workloads used seeds `920187` and `61381711`. Each group had 16 candidates and 32 questions about present or absent topics or intents. The conversation filters excluded 22 targets, which count as misses. The selector received no labels.

- [SQuAD 1.1](https://rajpurkar.github.io/SQuAD-explorer/) paired a training question of at least seven words with a 60–210 character sentence containing its annotated answer.
- [CLINC150](https://github.com/clinc/oos-eval) paired a request with a different training utterance of the same intent. Shared intent does not guarantee an answer or matching values.
- The 108 independently written synthetic projects contained 719 exchanges. Each project had five answerable questions and five negative controls.

**Original context measurements.** The conversation sections, including instructions and separators, fell from 825,391 to 808,172 UTF-8 bytes and from 180,110 to 167,626 tokens with `o200k_base`. Peak size stayed at 461 bytes. Individual requests can use more memory when the selector finds a previously missed result.

| Warm ranking on macOS with Node.js 24.16.0 | Median | 95th percentile |
|---|---:|---:|
| Factual questions | 16.33 → 14.58 µs | 31.33 → 25.79 µs |
| Short requests | 11.79 → 11.33 µs | 22.83 → 22.08 µs |
| Project chats | 14.88 → 12.38 µs | 47.38 → 40.79 µs |
| Combined | 14.88 → 13.46 µs | 31.42 → 26.17 µs |

**Timing.** Each selector ran eight timed passes after warmup, alternating execution order. With fresh exchange objects, the median changed from 41.33 to 37.08 µs for factual questions, 21.88 to 22.00 µs for short requests and 23.29 to 20.42 µs for project chats. These measurements exclude startup, prompt assembly, network calls and inference. The [selector tests](tests/semantic.spec.ts) cover ranking and context limits. The [Web preset tests](../../../apps/cli/tests/web-agent-presets.e2e.ts) exercise restarts, corrections and project isolation.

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
| [`src/answers.ts`](src/answers.ts) | Checks that saved text holds the kind of fact a question requests. |
| [`src/subjects.ts`](src/subjects.ts) | Rejects an exchange that answers the same question about another subject. |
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

Indirectly, through the logged system prompt and logged user-role messages, the model receives the selected SDK declarations, an example `run_code` body for Chrome or desktop tasks in TypeScript, project hints and bounded excerpts of relevant project chats.

#### KV Cache effect

The wire tool stays fixed. The system prompt changes when a request needs guidance that the chat has not shown, when a request rules out tools, and when the active interaction tool changes. Most routes rewrite the head system message on a change, so the provider processes the whole chat again. Routes with in-history updates append the new prompt instead. Project memory never changes the system prompt. Removing an excerpt invalidates the cache from that message, which normally belongs to the previous request. On routes with in-history updates, a removal also merges the appended prompt copies, so the first removal after a prompt change rewrites the head once. A memory reset or a request to ignore project memory sets `replaceSystemPrompt`. A reset also replaces the hint messages, which can sit early in the chat. During a reset or opt-out, `recall_memory` returns no matches even if the model supplies a different query. Earlier tool results remain in the chat. The same selection and schemas produce stable SDK text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this row needs special care. They are current package constraints, not a task backlog.

- Semantic matches are approximate. The model favors English. Similar topics can produce false matches, and a decision outside the retained exchanges may be missed.
- The [subject check](src/subjects.ts) cannot tell a synonym from a different subject. It can reject “garden society” for a saved “allotment society”, and it misses subjects whose surrounding wording also changes. Questions that begin with “why” or expect yes or no receive no check, nor do “what” and “which” questions about other kinds of facts.
- A failed or interrupted checkpoint write can leave a cold preference stale. A chat outside the fallback window needs a compatible checkpoint or a new completed request before it contributes preferences.
- **The runtime stays host-plane** — a preset can select PTC mode but cannot supply the TypeScript runtime it needs; a deployment that composes none can compose no PTC preset.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
