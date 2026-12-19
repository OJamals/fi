---
description: "自定义 Web 配置可启用预设选择器、只读配置查看器和新任务默认值设置。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-agent-preset

[English](README.md) | 中文

## 概述

自定义网页端配置可启用 `ui-agent-preset` 并将 `agent-preset-registry.config.allowSelectedDefault` 设为 `true`，以选择 Agent 预设、查看配置并更改新会话默认值。默认网页端和桌面端会自动选择工具，因此停用此插件。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

每个预设卡片都提供「查看配置」，以只读 YAML 显示声明的插件列表及 `!!js` 条件。即使预设加载失败，仍可查看配置并对照诊断信息排查。按 Escape 关闭查看器并将焦点移回卡片。离开设置时查看器关闭，延迟到达的响应不会重新打开它。

开启通用设置中的代码工作工具后，选择可用的默认项也会同步当前新任务页面的空白会话。关闭后，新会话选择器隐藏，设置卡片仍可更改保存的默认项，已打开的空白会话保留原预设。只有自定义配置声明 `cordis` 且支持启动会话时，才会显示创造入口。

已识别的预设 ID 提供只读的模式说明与使用示例对话框。各页签保留各自的滚动位置；关闭后焦点回到打开它的操作。帮助不会改变新任务默认值。默认徽标取代卡片的分组徽标，预设 id 显示在标题旁。指南文案与示例归本包所有。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`agentPresets/list` 提供列表并标记当前默认值，`agentPresets/read` 为查看器提供一条声明的 YAML；默认值的修改写入 `agent-preset-registry` settings 命名空间。选择器、空白会话同步和只读会话标签使用记录的 preset 标识。连接重置和设置更新会刷新列表。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Scope](../../core/scope/README.zh.md) — 注册隔离。
- [Agent](../../core/agent/README.zh.md) — 会话运行时。
- [Cordis](../../../docs/cordis-primer.zh.md) — 插件配置与生命周期。

<a id="model-experience"></a>
## 模型体验

通过选定的 preset 间接影响模型，其插件拥有模型可见能力。

#### KV Cache effect

选择变更只影响之后的任务，已有插件与提示词保持不变。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- 配置查看器为只读。若要声明或覆盖预设，请使用组合包补丁并提供完整的子插件列表。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>

**运行时不变量：** 不发布 companion；状态由 Host 注册表拥有，客户端展示与选择行为由组件测试验证。
