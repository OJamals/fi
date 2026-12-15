---
description: "Set up native application control with explicit consent, bounded input and model-sized screenshots on macOS and Windows."
kind: "package-reference"
---

# @deepseek-ai/dsh-cua

English | [中文](README.zh.md)

## Summary

The native provider lets agents inspect and operate approved desktop applications through one `cua` tool. It loads its platform code only after the profile owner enables Computer Use.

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

Open **Plugins → Connections → Computer Use** on a trusted Host. Turn it on and refresh to check permissions. The first source build requires Swift 6 on macOS 14 or later, or the .NET SDK targeting .NET Framework 4.8 on Windows. In WSL, enable Windows interop. Desktop packaging builds the helper for the selected platform.

On macOS, grant **Accessibility** to inspect controls and **Screen Recording** to capture windows. Follow the system prompt for the application identified by macOS. The source helper is named **fi Computer Use Dev**. Ad hoc signatures can require fresh permission after a rebuild. Leave system-wide input off unless an application needs it. Each live root session must approve that input separately.

The Host loads the platform implementation only when Computer Use is enabled. Packaging replaces old JavaScript bundles and ships one compiled implementation with the public access types.

The Web bundle mounts `dsh-computer-use` and the `cua` entry. Set `enabled` and `blockSystemInput` on that entry. The optional `native` object accepts the selected platform's [macOS](src/macos/index.ts) or [Windows](src/windows/index.ts) fields and [shared limits](src/config.ts). A separately installed package needs a staged helper or an absolute `native.helperPath` pointing to a trusted executable.

Use **Forget decision** to remove a saved grant or refusal for future requests. Existing session grants continue. Disable Computer Use to disconnect all active tools in the profile.

<a id="understand-the-implementation"></a>
## Understand the implementation

[The runtime](src/runtime.ts) validates requests before connecting. A native application identity (`CuaApplicationId`) is a digest of platform attributes. Each agent owns its handles. If the helper returns a different application identity for a selected handle, the host closes that connection and requires a fresh selection. [Application access](src/application-access.ts) checks the live root's session decision and saved profile rules before dispatch. Other chats cannot borrow those handles. [The settings service](src/access.ts) returns saved decisions separately from operating-system permission observations. Only an explicit human request can open an OS prompt. It exposes no arbitrary native dispatch.

The [native client](src/native-client.ts) limits frame sizes and waits for cancellation and cleanup. The host sends requests and cancellations only. Unsolicited requests to dispatch input close the connection. The [coordinate mapper](src/coordinates.ts) uses the delivered screenshot dimensions. Held keys and buttons are released at the end of a turn or when a connection closes. The permission store owns a single serialized decision record. No runtime invariant companion is published because no independent registry mirrors the record.

<a id="further-exploration"></a>
## Further Exploration

See [provider ownership](../../../docs/subsystems/computer-use.md) and the [DeepSeek native implementation](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/computer-use).

<a id="model-experience"></a>
## Model Experience

### Desktop actions

#### What the model sees

Use `listApps` or `findApps`, then `getApp`. Read `listWindows` and `getState` before acting. Verify the result before repeating input. A denied selection stops the operation. Screenshots require a model route with image input and an attachment store.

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
