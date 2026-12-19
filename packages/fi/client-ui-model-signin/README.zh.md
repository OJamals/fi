---
description: "模型页面的订阅登录区块，面向使用 Claude Pro/Max、ChatGPT Plus/Pro、SuperGrok/X Premium 、Antigravity、OpenCode Console 与 Ollama Cloud 推理的用户，以及扩展其提供方范围的维护者。"
kind: "package-reference"
---

# @fi/client-ui-model-signin

[English](README.md) | 中文

## 概述

打开已有订阅时会自动加载可用模型。刷新失败后仍可编辑已保存的选择。

在模型页面选择**使用您的订阅登录**可连接已有账户。选择器列出此主机上可用的服务。需要密钥的提供方使用 API 密钥字段。当分区宽度不足时，所选提供方的状态和操作会移到选择器下方。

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

将它挂载到同时挂载了模型页面与 [`@fi/api-authorization-controller`](../api-authorization-controller/README.zh.md) 的浏览器 composition 中；[`@fi/authorization-bundle`](../authorization-bundle/README.zh.md) 会把这些全部组合好。

### 用户看到什么

Claude、ChatGPT、xAI 和 OpenCode Console 订阅分别选择 **claude**、**codex**、**grok** 和 **opencode**。**添加提供方**会启动登录并创建提供方条目。**设置提供方**使用现有授权。操作结果显示此条目提供的模型数量，展开数量即可查看模型。无需密钥的 opencode 条目会显示在这些控件下方。使用 Zen API 密钥的配置保留在模型主列表。

已登录的提供方显示“重新登录”，以替换过期 refresh token，并显示“移除登录”，以撤销已存储的授权而不触碰其 settings 条目。选择器只改变可见提供方；它不会启动认证或改变推理选择。未完成的本地认证或采用会禁用选择器。实时登录对话会显示其提供方名称，而完成的采用会选中其提供方并显示该结果。区块监听 `credentials/record-updated` 与 `credentials/reference-updated`，因此任何地方删除授权都会重新提供登录。它为列表显示加载和失败状态以及重试，检查每个一元 Remote 回复，并保留被拒操作的诊断。开始操作会清除先前的采用横幅，而操作标识会阻止已关闭或被替代的登录发布迟到的采用结果。

Antigravity、OpenCode Console 与 Ollama Cloud 的「添加提供方」编辑器采用已存储的授权；没有授权时引导用户回到此区块。已配置的订阅路由共用 Models 页面的名称与模型编辑器。「获取模型」打开可搜索目录；「添加所选」更新草稿，「应用」依据打开时的设置修订号写入已编辑字段。「恢复默认模型」移除选择覆盖。原生路由保留 ID 数组，pi-ai 保留模型元数据与高级设置。发现失败与写入冲突保留草稿。取消丢弃未保存编辑；保存期间操作栏被锁定。不提供共享渲染器的旧版 Models 槽位所有者继续使用原生编辑器回退。

`fi.search.sign-in` 插槽为搜索设置提供独立的状态存储，并复用授权对话。它提供 Exa、Parallel、Tavily 和 Firecrawl 的 OAuth 授权，以及四个原生订阅搜索系列。搜索提供方授权不会进入 Models 列表。登录、重新认证、取消、重试和移除搜索授权均在搜索卡片内完成；保存搜索偏好仍是独立操作。

### 增加另一个提供方

登录选择器、订阅设置和输入框使用小写服务名。凭据键和已保存的配置名称保持不变。

`src/client/store.ts` 中的 `SUBSCRIPTION_PROVIDER_IDS` 定义路由 ID 和顺序。`OFFERED` 由此生成凭据键。插件向 `ctx.modelSettingsSubscriptions` 提供可用路由，向 `ctx.modelSubscriptions` 提供静态 ID。选择器支持 OAuth、opencode 和 ollama cloud 的设备批准，以及 cline 的账户密钥。

选择器还提供 GitHub Copilot、Cursor、Kiro 和 Cline Free/Pass。Cline 专属账户密钥流程与 OAuth、设备批准并列提供；通用 API 密钥提供方仍由 Models 页面管理。四个原生路由使用 `fi-subscriptions` 编辑器及仅 ID 的模型选择。

<a id="understand-the-implementation"></a>
## 理解实现

注册通过 `settings.models.footer` 与 keyed 的 `settings.models.provider-editor` 槽位完成。原生编辑器使用页脚 store 完成设置，通过 settings 与 LLM Remote 操作编辑 profile 和发现模型。区块行由 `OFFERED` 白名单与 Host 已注册流程连接而成；`listAdoptable` 提供凭据范围到路由的映射。页脚在本地保存选择，从未完成尝试派生活跃提供方，并在外部刷新移除当前选择时回退到第一个剩余提供方。

store 同一时间只持有一次尝试，并把每个流帧折叠进去。`applyFrame` 是该状态之上的纯函数：`withdraw` 只撤回当前屏幕上的那个问题，而结束态会清除仍在显示的任何问题。每次登录、采用与移除都有操作标识，因此迟到的 Remote 回复不能改写较新的快照。释放时会使待完成操作失效，成功撤销授权的迟到结果也不能再发布。该状态中不保存任何密钥——用户输入的答复直接经由 `answer` 送出，草稿随即丢弃。

<a id="further-exploration"></a>
## 进一步探索

- [`@fi/api-authorization-controller`](../api-authorization-controller/README.zh.md) —— 本卡片所驱动的 Remote 命名空间。
- [`@deepseek-ai/dsh-client-ui-settings-models`](../../client/ui-settings-models/README.zh.md) —— 它所扩展的页面，以及它注册进入的槽位契约。
- [`@deepseek-ai/dsh-client-ui-model-selection`](../../client/ui-model-selection/README.zh.md) —— 它所贡献的仅供显示的订阅分组。
- [Agent Note：模型设置中的订阅 OAuth 登录](../../../.agents/notes/implemented/feature/2026-09-11-subscription-oauth-sign-in.zh.md)
- [Agent Note：composer 模型选择器中的订阅提供方](../../../.agents/notes/implemented/feature/2026-09-15-subscription-model-picker-section.zh.md)

<a id="model-experience"></a>
## 模型体验

无，本包是浏览器侧 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无，本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 移除登录会删除授权但保留 settings 条目；删除该条目是模型页面自身的动作，因此过期 token 的重置不会顺带改写提供方配置。

- 区块会在凭据失效通知时（密钥走 `reference-updated`，授权走 `record-updated`）以及自身操作结束后重新加载其行；第二个标签页中完成的 OAuth 也通过同一 record 事件通告。

<a id="dev-note"></a>
### 开发备注

测试使用脚本化的 Remote 回复，包括手动释放的采用回复，以覆盖响应失败与已被替代的异步工作。

**Runtime invariant:** 不发布 companion。Host 是唯一事实来源；卡片状态由 `list` 与其所发起尝试的帧重建。
