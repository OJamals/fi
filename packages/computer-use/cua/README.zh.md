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

在 macOS 上，蓝色边框标出 fi 正在操作的窗口，fi 标记位于窗口控制按钮下方。独立指针随操作移动，点击时显示圆环。提示层不拦截点击，操作暂停后自动消失。开启“减弱动态效果”可跳过指针移动动画。批准 Chrome 访问后，fi 可使用已有标签页。可选的 [fi Tabs 扩展](../../../apps/desktop/README.zh.md) 用于标记新任务，不改变访问权限。

Host 仅在启用电脑操作时加载对应平台的实现。打包会替换旧版 JavaScript 包，只分发一份编译后的实现和公开访问类型。

Web 组合包挂载 `dsh-computer-use` 和 `cua` 条目。可在该条目上设置 `enabled` 与 `blockSystemInput`。可选的 `native` 对象接受 [macOS](src/macos/index.ts) 或 [Windows](src/windows/index.ts) 对应的平台字段和[共享限制](src/config.ts)。单独安装的包需要预先部署助手，或用 `native.helperPath` 指向可信可执行文件的绝对路径。

使用**忘记决定**可移除已保存的授权或拒绝，以后再次询问。已有会话继续持有授权。停用电脑操作会断开此配置的所有活动工具。

先调用 `findApps`，再调用 `getApp` 并添加顶层字段 `observe: "windows"`，获准后一次返回所选应用及其窗口列表。拒绝选择应用即停止操作。调用 `getState` 时设置 `showDiff: true`，首次获取完整树，以后获取变更。

执行 `invoke` 等带 `params.windowId` 的单次操作时，可添加 `observe: "changes"` 读取最新差异，或使用 `observe: "state"` 读取完整树。响应包含 `result` 和 `observation`。即时读取可能早于异步更新。读取失败时，操作结果会附带 `observationError`。先检查最新状态，再判断是否需要再次操作。按住和释放按键或鼠标键需要单独调用。

截图要求模型路由支持图片输入并配置附件存储。使用 `observe: "changes"` 时，若新截图与上次交付的截图具有相同的智能体、窗口、几何信息、模型路由和 PNG 字节，响应会返回 `unchanged: true` 和尺寸。比较仅保留摘要和图片尺寸。省略 `observe` 可重新获取图像。

<a id="understand-the-implementation"></a>
## 理解实现

[运行时](src/runtime.ts)先验证请求，再建立连接。原生应用标识（`CuaApplicationId`）是平台属性摘要。每个智能体拥有独立句柄。如果辅助程序为已选句柄返回不同的应用标识，宿主会关闭该连接并要求重新选择应用。[应用访问控制](src/application-access.ts)在执行前检查在线根会话的决定及保存的配置规则。其他聊天不能借用这些句柄。[设置服务](src/access.ts)分别返回保存的决定与操作系统权限状态。只有用户明确请求时才会打开系统提示。设置服务不支持任意原生调用。

在 macOS 上，每次检查窗口时先向 WindowServer 直接查询目标。对于未返回的隐藏窗口，再查询完整列表。每次 `findApps` 请求最多解析一次各运行进程的可执行文件路径，请求结束即丢弃索引。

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
