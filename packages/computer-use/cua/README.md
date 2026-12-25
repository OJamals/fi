---
description: "Set up native application control with explicit consent, bounded input and model-sized screenshots on macOS and Windows."
kind: "package-reference"
---

# @deepseek-ai/dsh-cua

## Summary

Use the `cua` tool to inspect approved macOS and Windows apps, operate a specific control and check the result. If a window draws text that the accessibility tree omits, fi can read just that region locally. The provider loads its platform code only after the profile owner enables Computer Use.

## Table of Contents

- [Use this package](#use-this-package)
  - [Watch activity and manage access](#watch-activity-and-manage-access)
  - [Find a control and verify an action](#find-a-control-and-verify-an-action)
  - [Hover, scroll and edit](#hover-scroll-and-edit)
  - [Read text and capture windows](#read-text-and-capture-windows)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Open **Plugins → Connections → Computer Use** on a trusted Host. Turn it on and refresh to check permissions. The first source build requires Swift 6 on macOS 14 or later, or the .NET SDK targeting .NET Framework 4.8 on Windows. In WSL, enable Windows interop. Desktop packaging builds the helper for the selected platform.

On macOS, grant **Accessibility** to inspect controls and **Screen Recording** to capture windows. Follow the system prompt for the application identified by macOS. The source helper is named **fi Computer Use Dev**. Ad hoc signatures can require fresh permission after a rebuild. Leave system-wide input off unless an application needs it. Each live root session must approve that input separately.

### Watch activity and manage access

On macOS a blue border marks the window fi is using. When Accessibility reports the title bar buttons, a smaller outline fits around them. A simulated pointer with a **fi** badge follows moves and drags and pulses once per click. It rests near the top left until the first pointer action. The overlay ignores clicks and stays visible between reads. The bundled helper keeps the indicator visible until the turn ends, the target disappears or the connection closes. Switching targets clears the position. Set `native.controlOverlayIdleMs` above zero to hide it after an idle interval. The same window resumes at the last position within the turn. **Reduce motion** skips travel and ring expansion.

During a turn, the chat shows the last approved application and action. Choose **Preview window** for a live view of that window. Changing targets, leaving the chat, hiding the page or ending the turn stops the preview. The bundled helpers capture frames on demand with the app’s existing permission. These frames stay out of model requests, tool results and saved attachments. The longest edge defaults to 640 pixels (`native.previewSize`), frames are at least 750 ms apart (`native.previewIntervalMs`) and activity expires after 30 seconds without another operation (`native.previewIdleMs`).

On macOS, fi can remind the agent to recheck an approved window when another agent, a user or automation interacts with it. The helper observes input metadata for up to 30 seconds after use. Set `native.recentActivityWindowMs` to change this period or `"off"` to disable notices. Detection depends on macOS permissions and can miss process-directed events or Accessibility actions. A quiet window can still change.

Use the [standalone MCP profile](../cua-mcp/README.md) to connect a local client that supports consent forms.

The Host loads the platform implementation only when Computer Use is enabled. Packaging replaces old JavaScript bundles and ships one compiled implementation with the public access types.

The Web bundle mounts `dsh-computer-use` and the `cua` entry. Set `enabled` and `blockSystemInput` on that entry. The optional `native` object accepts the selected platform's [macOS](src/macos/index.ts) or [Windows](src/windows/index.ts) fields and [shared limits](src/config.ts). A separately installed package needs a staged helper or an absolute `native.helperPath` pointing to a trusted executable.

With **Full access**, fi can use new apps without asking. It checks the chat’s current mode before each operation and saves no automatic grant. Blocked apps stay blocked. Other modes ask before first use. Use **Forget decision** to remove a saved grant or refusal for future requests. Existing session grants continue. Disable Computer Use to disconnect all active tools in the profile.

### Find a control and verify an action

For a background Chrome tab, use the [Chrome connector](../../../apps/desktop/README.md#chrome-connector). When working through native app permissions, inspect the running browser and its tab strip. Select the matching control with `invoke` or use the browser’s tab search. Read the page again and verify the site before reporting a result. If several tabs match, ask which one to use. This path uses the browser’s app permissions and works without a Chrome page attachment.

If you know the app, pass its exact name in `params.selector` to `getApp` and set `observe: "state"` at the top level. Otherwise use `findApps` first. After approval, fi reads the sole visible window on the current desktop. If there are several candidates or none, choose from `windows`. Use `observe: "windows"` to request just the inventory. Denial stops the operation. On macOS, both `[42] AXButton` and `42 AXButton` identify element `42` in the current snapshot. For subsequent changes use `getState` with `params.showDiff: true` and omit `observe`.

With the bundled macOS or Windows helper, add top-level `find: {name: "fi", role: "AXButton"}` to `getApp`, `activate`, a window action or `getState`. On an action, `find` filters the state returned after the action. The helper searches fresh state and transfers only matching controls. Use the role shown by that platform. Exact names take priority over substrings, ignoring case. Pass `observation.target` directly as the next action’s `params` (`getState` returns `target` directly). Only one exact match in a complete window yields a target. Otherwise inspect `matches`, capped by `native.maxControlMatches` (default 20). With `observe: "state"`, `activate` reads the activated window or returns the window list if the helper reports no window.

Pass a window target to `readControl` to read `enabled`, `focused`, `selected` and `expanded` without fetching a tree or field values. Unsupported flags return `null`. Before using a retained control, the helper checks its identity and any recorded containing row. On `STALE_SNAPSHOT`, reacquire the target.

On a single window action such as `hover` or `scroll`, use `expect: {name: "Open", timeoutMs: 1000}` for one exact control or `expect: {property: "selected", equals: true, timeoutMs: 1000}` for the targeted element. Omit `observe` and `find`. fi reads immediately and repeats only the observation every `native.verificationPollMs` (default 50) within 1–5000 ms. Only `verification: "matched"` confirms the condition. Check fresh state after `timeout`, `unknown` or `notDispatched` before deciding whether to act again.

For example, to open an invoice, find the row by its invoice number. If two rows match, inspect the surrounding labels before choosing one. After opening the invoice, check for a heading unique to that invoice. If the check times out, read the window again before clicking. A second click could close a panel that opened late.

### Hover, scroll and edit

To reveal controls on a row, call `hover` with `appHandle`, `windowId`, `snapshotId` and the row’s `elementId`. It uses the same targets and permissions as `mouseMove`. On macOS, fi prefers accessibility actions. Otherwise it sends a move to the selected window without clicking or moving the system pointer. When a safe hover is unavailable, the error identifies the failed Accessibility lookup or missing paired actions and reports whether the window is in front on the current Space. Follow the recovery message and read fresh state before another attempt. A failed hover does not switch Spaces or activate a background window.

Add `observe: "changes"` to read the window after the hover. The host waits `native.hoverObservationDelayMs` before that read (150 ms by default, configurable from 0 to 5000 ms). A hidden button can already appear in the accessibility tree, so the diff may be empty. Use the new snapshot to click the row’s own button and verify the resulting selection before entering text.

To reach the beginning or end of a long conversation, first look for a jump control such as “Jump to user message 1”. Otherwise, pass `scroll` an `appHandle`, a `windowId`, a `direction` (`up`, `down`, `left` or `right`) and `lines` (1–10, default 1). Positive `deltaLinesY` and `deltaLinesX` move up and left. Omit coordinates to scroll the center. To target a pane without a screenshot, add `relative: true` and supply `x` and `y` in thousandths of the window dimensions (0–999).

On bundled macOS builds, use `observe: "viewport"` with a window read or action to see items whose bounds intersect the window. This excludes unpositioned items and one-point strips reported for clipped content. A window intersection cannot establish that another pane or window leaves an item visible. Compare text before scrolling again. A requested observation waits `native.scrollObservationDelayMs` (default 120 ms). Within one code call, `native.maxUnobservedScrolls` (default 3) limits wheel events until a fresh state read or screenshot of the target.

Use `sequence` for a predictable edit in one approved app. Pass `appHandle` and `steps`, such as `[{"key":"a","modifiers":["command"]},{"text":"Draft"},{"key":"tab"}]` on macOS. On Windows include `windowId` and use `control` for Select All. The default range is 2–8 steps. Set `native.maxSequenceSteps` between 2 and 32. The host validates all steps, sends one at a time and reads changes once at the end. Use `observe: "state"` for the full tree. System input, clipboard operations and held keys are unavailable in a sequence.

Keep submissions and decisions separate. If a step fails or the provider reports a foreground change, `stoppedAt` identifies the step starting at 1 and `completed` counts acknowledged inputs. Earlier edits remain in place. Check the resulting state before continuing and never replay the entire sequence.

For a single action such as `invoke` with `params.windowId`, add `observe: "changes"` for a fresh tree diff or `observe: "state"` for a full read. The response includes `result` and `observation`. An immediate read can precede an asynchronous update. If the read fails, `observationError` accompanies the action result. Inspect fresh state before deciding whether another action is necessary. Holding and releasing keys or buttons requires separate calls.

### Read text and capture windows

For labels missing from the accessibility tree, use `readText` with `appHandle`, `windowId`, `region: { x, y, width, height }` in integer thousandths of the window from its top left, and `maxLines` (1–100). The bundled macOS and Windows helpers require the same window access and capture permissions as screenshots. They recognize the crop locally and send only text, window geometry, line boxes in the same units and confidence (`null` on Windows). Each line is limited to 512 UTF-16 units. Check `truncated` and verify uncertain text before acting. Text-only models can use this operation. Windows requires a supported OCR language. macOS uses fast recognition when Vision supports all preferred languages in that mode. Other languages may be missed. Otherwise, the accurate model can take longer to load than the screenshot timeout allows.

Screenshots require a model route with image input and an attachment store. For providers with a screenshot method, `getApp` reports `screenshotAvailable` for the current route, including under `result` when observing the window. Use this value after a route or configuration change. `getCapabilities` lists `screenshot` only when both requirements are met. System permissions are separate. When the current account and model omit image support, the [LLM service](../../llm/llm/README.md) checks a synthetic PNG before allowing screenshots. When fi withholds screenshots, both methods return `screenshotUnavailableReason` to distinguish missing storage, unavailable model information and text-only input. With `observe: "changes"`, a fresh capture returns `unchanged: true` and dimensions when the last delivered screenshot matches the agent, window, geometry, model route and exact PNG bytes. The comparison retains a digest and image dimensions. Omit `observe` to request the image again.

<a id="understand-the-implementation"></a>
## Understand the implementation

[The runtime](src/runtime.ts) validates requests before connecting. A native application identity (`CuaApplicationId`) is a digest of platform attributes. Each agent owns its handles. If the helper returns a different application identity for a selected handle, the host closes that connection and requires a fresh selection. [Application access](src/application-access.ts) checks the live root's session decision and saved profile rules before dispatch. Other chats cannot borrow those handles. [The settings service](src/access.ts) returns saved decisions separately from operating-system permission observations. Only an explicit human request can open an OS prompt. It exposes no arbitrary native dispatch.

On macOS, each window check asks WindowServer for the target directly and falls back to the complete list for hidden windows. Each `findApps` request resolves the executable of each running entry at most once and discards the index on completion. When the accessibility tree preserves element order and parent links, fi compares rows directly and keeps their action IDs. Clicks and keystrokes resolve full application metadata only for potential system file panel recipients.

The [native client](src/native-client.ts) limits frame sizes and waits for cancellation and cleanup. The host sends requests and cancellations only. Unsolicited requests to dispatch input close the connection. The [coordinate mapper](src/coordinates.ts) uses the delivered screenshot dimensions. When a program ends with keys or buttons still held, a message after its result lists them for the model. Held keys and buttons are released at the end of a turn or when a connection closes. On Windows, interrupted window input releases tracked keys and buttons in reverse order at their original recipients, even if focus has moved. Cleanup retries a refused release while the connection remains available. The permission store owns a single serialized decision record. No runtime invariant companion is published because no independent registry mirrors the record.

<a id="further-exploration"></a>
## Further Exploration

See [provider ownership](../../../docs/subsystems/computer-use.md) and the [DeepSeek native implementation](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/computer-use).

<a id="model-experience"></a>
## Model Experience

### Desktop actions

#### What the model sees

The `cua` tool accepts one operation and an optional observation. An action with `observe` returns the original result alongside a fresh observation or a separate read error.

#### Token effect

Enabling the provider adds one tool definition and a short instruction. Accessibility trees and screenshot tokens depend on the requested window.

#### KV Cache effect

Enabling the tool or changing the input policy changes the tool schema and instructions. Disabled profiles add neither to requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Desktop sharing** — separate sessions can target the same app. Coordinate work and avoid simultaneous input.
- **Platform support** — ordinary Linux desktops have no native provider. Protected windows can prevent capture.

<a id="dev-note"></a>
### Dev Note

Run `swift test --package-path packages/computer-use/cua/native` for native macOS fixtures. The TypeScript transport tests use scripted streams.

The Windows build embeds the [request schema](windows/protocol.schema.json) in the protocol assembly. Keep it in sync with the [host operations](src/protocol.ts) when updating the native helper.
