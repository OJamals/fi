---
description: "在 macOS 和 Windows 上启用原生应用操作，管理授权、输入限制和模型截图尺寸。"
kind: "package-reference"
---

# @deepseek-ai/dsh-cua

[English](README.md) | 中文

## 概述

原生提供方通过 `cua` 工具让智能体查看和操作获准使用的桌面应用。仅在配置所有者启用电脑操作后加载平台代码。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在可信主机上打开**插件 → 连接 → 电脑操作**，启用后刷新以检查权限。首次从源码构建时，macOS 14 或更高版本需要 Swift 6，Windows 需要能以 .NET Framework 4.8 为目标的 .NET SDK。WSL 需要启用 Windows 互操作。桌面打包会为目标平台构建助手。

在 macOS 上授予**辅助功能**权限以读取控件，授予**屏幕录制**权限以截取窗口。按照系统提示为 macOS 指定的应用授权。源码助手名称为 **fi Computer Use Dev**。重新构建后，临时签名可能要求重新授权。仅在应用需要时开启系统级输入。每个在线根会话还须单独批准该权限。

在 macOS 上，蓝色边框标出 fi 正在操作的窗口。辅助功能提供标题栏按钮的位置时，较小的轮廓会围住这些按钮。带有 **fi** 标记的模拟指针跟随移动和拖拽操作，每次点击都会显示一次圆环。首次指针操作前，指针停在窗口左上方。提示层不拦截点击，两次读取之间保持可见。随附的辅助程序会持续显示指示器，直到回合结束、目标消失或连接关闭。切换目标会清除位置。将 `native.controlOverlayIdleMs` 设为大于零的值，可让指示器在空闲一段时间后隐藏。同一回合内返回同一窗口时，指针从上次的位置恢复。开启“减弱动态效果”可跳过移动和圆环扩张动画。批准 Chrome 访问后，fi 可使用已有标签页。可选的 [fi Tabs 扩展](../../../apps/desktop/README.zh.md) 用于标记新任务，不改变访问权限。

Host 仅在启用电脑操作时加载对应平台的实现。打包会替换旧版 JavaScript 包，只分发一份编译后的实现和公开访问类型。

Web 组合包挂载 `dsh-computer-use` 和 `cua` 条目。可在该条目上设置 `enabled` 与 `blockSystemInput`。可选的 `native` 对象接受 [macOS](src/macos/index.ts) 或 [Windows](src/windows/index.ts) 对应的平台字段和[共享限制](src/config.ts)。单独安装的包需要预先部署助手，或用 `native.helperPath` 指向可信可执行文件的绝对路径。

在**完全权限**模式下，fi 可直接使用新应用。每次操作前都会检查当前对话的权限模式，不保存自动授权。已阻止的应用仍被阻止。其他模式在首次使用前会询问。使用**忘记决定**可移除已保存的授权或拒绝。已有会话继续持有授权。停用电脑操作会断开此配置的所有活动工具。

要查看已打开的浏览器标签页，请检查正在运行的浏览器及其标签栏。使用 `invoke` 选择匹配的控件，或使用浏览器的标签页搜索功能。报告结果前，请重新读取页面并核对网站。如果多个标签页匹配，请询问用户要使用哪一个。此方式遵循浏览器应用的访问设置，无需在 Chrome 中附加网页。

如果已知应用，可直接调用 `getApp` 并设置 `observe: "state"`，否则先调用 `findApps`。获准后，如果当前桌面只有一个可见窗口，fi 会读取其状态。如果有多个候选窗口或没有候选窗口，请从 `windows` 中选择。只需要窗口列表时使用 `observe: "windows"`。拒绝授权即停止操作。在 macOS 上，`[42] AXButton` 和 `42 AXButton` 都表示当前快照中的元素 `42`。后续读取可调用 `getState` 并设置 `showDiff: true`。

在 macOS 上，可在 `getApp`、`activate`、窗口操作或 `getState` 的顶层添加 `find: {name: "fi", role: "AXButton"}`。它读取最新状态，可按角色过滤，忽略大小写，并优先返回名称完全匹配的控件。将 `observation.target` 直接用作下一次操作的 `params`（`getState` 直接返回 `target`）。仅在完整窗口中有一个完全匹配项时才返回操作目标。否则请查看 `matches`，返回数量上限由 `native.maxControlMatches` 设置（默认 20 个）。设置 `observe: "state"` 后，`activate` 会读取激活的窗口；如果辅助程序未报告窗口，则返回窗口列表。

要显示某一行的控件，请调用 `hover` 并传入 `appHandle`、`windowId`、`snapshotId` 和该行的 `elementId`。它与 `mouseMove` 使用相同的目标和权限。在 macOS 上，fi 优先使用辅助功能操作。如果没有可用的操作，fi 会向所选窗口发送移动事件，不会点击或移动系统指针。如果收到 `FOREGROUND_REQUIRED`，请激活应用并读取最新状态，然后再次悬停。

添加 `observe: "changes"` 可在悬停后读取窗口。主机会在读取前等待 `native.hoverObservationDelayMs` 指定的时间（默认为 150 毫秒，可设置为 0 至 5000 毫秒）。隐藏的按钮可能已在辅助功能树中，因此差异可能为空。请使用新快照点击该行的按钮，并在输入文字前核对所选目标。

要到达长对话的开头或结尾，请先查找“跳转到用户消息 1”等控件。否则，向 `scroll` 传入 `appHandle`、`windowId`、`direction`（`up`、`down`、`left` 或 `right`）及 `lines`（1–10，默认 1）。正的 `deltaLinesY` 和 `deltaLinesX` 分别向上和向左滚动。省略坐标时在窗口中心滚动。无需截图即可指定窗格，请添加 `relative: true` 并以窗口宽高的千分比（0–999）传入 `x` 和 `y`。

在随附的 macOS 版本中，可在读取窗口或执行操作时使用 `observe: "viewport"`，查看与窗口相交的元素。结果排除没有位置的元素和内容被裁剪后留下的单点宽或高的条带。窗口相交并不能确定元素未被其他窗格或窗口遮挡。再次滚动前请比较文本。请求观察时会等待 `native.scrollObservationDelayMs`（默认 120 毫秒）。同一次代码调用内，`native.maxUnobservedScrolls`（默认 3）限制滚轮事件数量，重新读取目标窗口状态或获取截图后可继续滚动。

在同一已授权应用内执行可预期的编辑时，使用 `sequence`。传入 `appHandle` 和 `steps`，例如在 macOS 上使用 `[{"key":"a","modifiers":["command"]},{"text":"Draft"},{"key":"tab"}]`。在 Windows 上还需传入 `windowId`，全选时使用 `control`。默认允许 2–8 步，可将 `native.maxSequenceSteps` 设为 2 至 32。主机先校验所有步骤，再逐个发送，结束后读取一次变更。使用 `observe: "state"` 可读取完整树。序列不支持系统级输入、剪贴板操作或持续按键。

提交和需要判断的操作应单独执行。如果某一步失败或提供方报告前台变化，`stoppedAt` 标明从 1 开始计数的停止步骤，`completed` 表示已确认的输入次数。已完成的编辑会保留。继续操作前先核对状态，切勿重放整个序列。

执行 `invoke` 等带 `params.windowId` 的单次操作时，可添加 `observe: "changes"` 读取最新差异，或使用 `observe: "state"` 读取完整树。响应包含 `result` 和 `observation`。即时读取可能早于异步更新。读取失败时，操作结果会附带 `observationError`。先检查最新状态，再判断是否需要再次操作。按住和释放按键或鼠标键需要单独调用。

截图要求模型路由支持图片输入并配置附件存储。若提供方提供截图方法，`getApp` 会返回当前路由的 `screenshotAvailable`，附带窗口观察时该字段位于 `result` 内。路由或配置变更后，以最新值为准。两项条件均满足时，`getCapabilities` 才会列出 `screenshot`。系统权限需另行检查。若当前账户和模型未声明图片支持情况，[LLM 服务](../../llm/llm/README.zh.md)会先用合成 PNG 检查，再决定是否允许截图。若 fi 无法提供截图，两种方法均返回 `screenshotUnavailableReason`，以区分缺少附件存储、无法获取模型信息和仅支持文本输入等情况。使用 `observe: "changes"` 时，若新截图与上次交付的截图具有相同的智能体、窗口、几何信息、模型路由和 PNG 字节，响应会返回 `unchanged: true` 和尺寸。比较仅保留摘要和图片尺寸。省略 `observe` 可重新获取图像。

<a id="understand-the-implementation"></a>
## 理解实现

[运行时](src/runtime.ts)先验证请求，再建立连接。原生应用标识（`CuaApplicationId`）是平台属性摘要。每个智能体拥有独立句柄。如果辅助程序为已选句柄返回不同的应用标识，宿主会关闭该连接并要求重新选择应用。[应用访问控制](src/application-access.ts)在执行前检查在线根会话的决定及保存的配置规则。其他聊天不能借用这些句柄。[设置服务](src/access.ts)分别返回保存的决定与操作系统权限状态。只有用户明确请求时才会打开系统提示。设置服务不支持任意原生调用。

在 macOS 上，每次检查窗口时先向 WindowServer 直接查询目标。对于未返回的隐藏窗口，再查询完整列表。每次 `findApps` 请求最多解析一次各运行进程的可执行文件路径，请求结束即丢弃索引。如果辅助功能树的元素顺序和父子关系未变，fi 会直接逐行比较并保留操作 ID。处理点击和按键时，只为可能接收输入的系统文件面板解析完整应用信息。

[原生客户端](src/native-client.ts)限制帧大小并等待取消和清理完成。宿主仅发送请求和取消消息。若辅助程序主动请求派发输入，宿主会关闭连接。[坐标映射](src/coordinates.ts)使用实际交付的截图尺寸。回合结束或断开连接时释放按住的按键和鼠标键。权限存储只有一份串行化决策记录，没有独立的镜像注册表，因此本包不单独安装运行时不变量检查。

<a id="further-exploration"></a>
## 进一步探索

参阅[提供方归属](../../../docs/subsystems/computer-use.zh.md)及 [DeepSeek 原生实现](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/computer-use)。

<a id="model-experience"></a>
## 模型体验

### 桌面操作

#### 模型看到什么

`cua` 工具接受单次操作和可选的观察请求。带有 `observe` 的操作会返回原始结果，并附上最新观察结果或单独的读取错误。

#### Token 影响

启用提供方会加入一个工具定义和简短说明。辅助功能树和截图使用的令牌数取决于目标窗口。

#### KV Cache 影响

启用工具或更改输入策略会改变工具定义和指令。停用时请求中不包含这两项。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **桌面共享**——不同会话可以操作同一应用。请协调任务，避免同时输入。
- **平台支持**——普通 Linux 桌面没有原生提供方。受保护窗口可能禁止截图。

<a id="dev-note"></a>
### 开发备注

运行 `swift test --package-path packages/computer-use/cua/native` 检查 macOS 原生测试。TypeScript 传输测试使用模拟数据流。

Windows 构建会将[请求架构](windows/protocol.schema.json)嵌入协议程序集。更新原生辅助程序时，请确保该架构与[宿主操作](src/protocol.ts)保持一致。
