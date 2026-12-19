---
description: "从 GitHub 插件市场或本地目录安装 Claude 和 Codex 插件，在 fi 中管理技能、MCP 工具与命令钩子。"
kind: "package-reference"
---

# @deepseek-ai/dsh-plugin-compat

[English](README.md) | 中文

## 概述

从 GitHub 插件市场或本地目录安装 Claude 或 Codex 插件。fi 扫描文件时不会执行插件，并会启用支持的技能。请先检查每个 MCP 服务器和命令钩子，再逐项启用。也可以单独添加 MCP 服务器。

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

### 何时选择

使用此服务可向 fi 添加兼容插件。在**插件 → 插件仓库**中，可以从 `anthropics/claude-plugins-official` 或 `openai/plugins` 选择预列出的插件，刷新目录或添加可信的公开 GitHub 插件市场。移除仓库会保留已安装的插件。移除插件会解除关联并保留磁盘上的文件。

在**设置 → 钩子**中查看各条命令、匹配条件和超时时间。仅启用可信命令。命令在会话工作区中运行，可以读取提示和工具数据。注册表同时保存自定义命令和插件授权。编辑自定义命令会清除其授权。暂停钩子时会保留授权，技能和 MCP 服务器仍可用。 移除导入的钩子会清除其注册表条目和工作区覆盖项，保留其他组件和插件文件。更新已变更的插件可能会重新导入该钩子，此时需要重新授权。

### 启用插件与命令

Web 配置为[插件](../../client/ui-plugin-manager/README.zh.md)页面启用注册表。基础包默认禁用这两行。应用以下补丁可同时启用注册表及可选命令。

```yaml
- id: plugin-compat
  name: '@deepseek-ai/dsh-plugin-compat'
  disabled: false
- id: plugin-compat-command
  name: '@deepseek-ai/dsh-plugin-compat/command'
  disabled: false
```

`home` 指定注册表目录，默认为 fi 主目录。`maxFiles`、`maxFileBytes`、`maxTotalBytes` 和 `maxEntries` 限制每次扫描的规模。`maxArchiveBytes` 限制下载包压缩前后的大小。`repositoryTimeoutMs` 和 `oauthTimeoutMs` 分别限制下载与交互式登录的时间。

### 导入并启用一个插件

可选命令插件可在全局范围内管理本地导入。

- `/plugin-import <本地插件目录>`——扫描该目录(`.claude-plugin/plugin.json` 或 `.codex-plugin/plugin.json` 清单,或 Claude 的无清单 `skills/`、`hooks/hooks.json`、`.mcp.json` 布局),并以全局作用域记录它。skill 会被启用;MCP 服务器与 hook 不会。
- `/plugin-list`——列出已导入的插件、其组件以及任何诊断信息。
- `/plugin-enable <plugin id> [skill|mcp|hook:<item id>]` / `/plugin-disable ...`——启用或禁用整个插件或其中一个组件。
- `/plugin-remove <plugin id>`——移除该关联。

更改会在新会话中生效。插件页面管理全局设置。移除插件中的服务器不会移除同一插件的其他组件。主机在私有注册表中保存环境变量值、HTTP 请求头和 OAuth 访问令牌。服务器可在声明中或连接测试时通过 Bearer 质询请求 OAuth。令牌过期后需重新登录。

注册表只在需要检查本地插件时加载扫描器。**从磁盘更新**会核对原始路径、格式和标识。文件发生变更时，fi 保留插件 ID 和数据目录，关闭所有组件并清除各工作区的组件覆盖值。插件总开关和工作区的插件开关保持原值。文件未更改时，版本号和授权均不变。

### 可观察的成功与失败

只有扫描有效时(所需清单存在且可解析、每个路径都保持在插件根目录内、每个发现的 MCP 服务器与 hook 都是受支持的形态之一),`/plugin-import` 才会成功;否则它会报告拒绝原因并不导入任何内容。激活时会重新扫描插件根目录,并拒绝挂载指纹与导入时不一致的插件,因此被编辑或删除的插件会明确失败,报出「请重新导入」的错误,而不会挂载过期或部分内容。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 设计理念

`src/manifest.ts` 是一个只读扫描器:它从不启动进程、执行脚本或打开 MCP 连接。它读取的每个文件都要通过针对插件根目录的词法与 `realpath` 包含检查(因此符号链接无法把它带出根目录之外),并以 `O_NOFOLLOW` 打开后按 inode 比对,才会计入配置的文件数、单文件字节数、总字节数与目录项数上限。它解析 skill frontmatter,依据一份明确的允许字段列表校验 MCP 的 `stdio`/HTTP 条目,并校验受支持的命令型 hook 子集,把每一个不受支持的事件、hook 类型或字段都记录为诊断信息,而不是悄悄丢弃。扫描结果携带一份基于每个发现文件确切字节内容的 SHA-256 指纹。

`PluginCompatService`(`src/index.ts`)在 `<dshHome>/plugin-compat.json` 处维护一份带版本号的 JSON 文档(全局插件,以及工作区级插件与覆盖项),通过 `dsh-atomic-write` 的文件锁与原子重命名写入。每次变更都通过一个内部队列序列化,并携带一个乐观并发修订号。`resolveForWorkspace()`(由 `agent/created` 调用)会重新扫描每个已启用的插件,并要求其指纹仍与导入时一致,才会把它返回用于挂载。

Host 按需加载扫描器和注册表解析器。打包时会替换旧版产物，除了打包后的 JavaScript 外，只保留公开类型入口的实现。

`src/runtime.ts` 把每个已解析、已启用、扫描器支持的贡献,作为子插件挂载到组合该会话的 agent 自身的 `agent.ctx` 上(因此会随该 agent 一起卸载):skill 贡献直接调用 `ctx.skills.register()`;MCP 服务器以转换后的 `StdioConfig`/`StreamableHttpConfig` 挂载 `dsh-mcp-client`;hook 贡献会生成一份私有的、权限为 `0o600` 的临时 `hooks.json`(随释放而清理),并挂载指向它的 `dsh-hooks-claude-code` 或 `dsh-hooks-codex`——与未经修改的部署已经使用的原生 bridge 相同。

每个 `IntegrationRequest` 写入操作都要检查注册表修订号。返回的 `IntegrationSettings` 只公开已保存的环境变量和请求头名称，值保存在权限为 `0600` 的 Host 注册表文件中。更改可执行文件、参数、工作目录或网址后必须替换已保存的值。每次保存都会禁用该服务器以供审核。`watchMcp` 持续发送配置文件中服务器的 `McpConnectionView` 记录，也发送与已启用设置完全一致的会话记录。匹配时会核对已保存的凭据。每条记录包含服务器名称、传输方式、加载模式、作用域、连接状态和工具名称。注册表变更时数据流结束。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/document.ts`](src/document.ts) | 主机读取已有注册表时校验已保存的插件和服务器设置 |
| [`src/manifest.ts`](src/manifest.ts) | 有边界的只读扫描器:发现、包含检查、校验、诊断、指纹 |
| [`src/index.ts`](src/index.ts) | `PluginCompatService`:持久化文档、变更队列与 `agent/created` 激活 |
| [`src/runtime.ts`](src/runtime.ts) | 把已解析的 skill、MCP 服务器与 hook 挂载到某个 agent 的作用域上下文 |
| [`src/command.ts`](src/command.ts) | `/plugin-import`、`/plugin-list`、`/plugin-enable`、`/plugin-disable`、`/plugin-remove` |
| [`src/types.ts`](src/types.ts) | 公共记录类型:`ManagedPlugin`、`ManagedPluginItem`、作用域与目标类型 |
| — | 不发布运行时不变式伴生入口:持久化文档的 `zod` schema 与每次激活时的指纹重校验,已经覆盖了本包能报告的每一个可能出现分歧的观测点,单独的伴生入口只会重复包装已有检查。 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Extensions 分组](../README.zh.md)——包的归属与子系统链接。
- [skill 提供方接缝](../../skill/skill/README.zh.md)与[文件系统 skill 提供方](../../skill/skill-filesystem/README.zh.md)——某个 skill 贡献会注册到的注册表。
- [MCP 客户端 bridge](../../mcp/mcp-client/README.zh.md)——转换后的 MCP 服务器配置会挂载到的接缝。
- [Claude Code hook bridge](../../hooks/hooks-claude-code/README.zh.md)与[Codex hook bridge](../../hooks/hooks-codex/README.zh.md)——生成的 `hooks.json` 会挂载到的 bridge。
- [Agent Note:本地 Claude 与 Codex 插件兼容性扫描](../../../.agents/notes/implemented/feature/2026-09-25-local-plugin-compatibility-scan.zh.md)——扫描器决策与被否决的替代方案。

-----

<a id="model-experience"></a>
## 模型体验

通过 `dsh-skill`、`dsh-mcp-client`、`dsh-hooks-claude-code` 与 `dsh-hooks-codex` 间接影响模型;已启用贡献的所有模型可见渲染均由这些包负责。

#### KV Cache 影响

在导入插件并启用某个组件之前没有任何影响。挂载之后,已启用的 skill、MCP 工具或 hook 会遵循渲染它的那个包已记录的 KV Cache 行为。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下限制说明本包不做什么。它们是当前包约束,不是任务积压。

- **手动添加的 MCP 服务器为全局设置。** 每个新智能体都会启动已启用的服务器。对同一服务器和设置版本的并发测试共用一个连接。保存新版本会取消尚未完成的测试。部署相关的覆盖值请使用原生 MCP 客户端配置。
- **GitHub 插件市场。** fi 读取默认分支，并安装同一仓库中的插件目录。目录不支持安装外部来源、归档中的链接或不兼容的组件。
- **指纹覆盖已发现的文件,而非其行为。** 它对扫描发现的每一份清单、skill、资源、MCP 与 hook 配置文件取哈希,但 hook 命令自身的脚本,以及它在运行时加载的任何依赖,都在指纹范围之外,也在本包的执行完整性保证之外。
- **不受支持的组件保持可见,但永不激活。** 扫描器无法识别的 skill 字段、hook 事件、hook 类型或清单键会被记录为诊断信息且无法启用;没有覆盖开关。
- **钩子支持。** fi 会等待启用的 `SessionStart` 命令完成后再发出首次请求。[Claude Code](../../hooks/hooks-claude-code/README.zh.md) 和 [Codex](../../hooks/hooks-codex/README.zh.md) 桥接器执行同步命令钩子。插件命令可读取环境变量 `PLUGIN_ROOT`、`PLUGIN_DATA`、`CLAUDE_PLUGIN_ROOT` 和 `CLAUDE_PLUGIN_DATA`。在 shell 命令中请用引号包裹路径。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

[插件管理器](../../client/ui-plugin-manager/README.zh.md)负责浏览器控件，[MCP 客户端](../../mcp/mcp-client/README.zh.md)负责发现、工具加载和重连。

</details>
