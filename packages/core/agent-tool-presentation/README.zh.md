---
description: "面向用户与维护者的 agent（智能体）平面呈现选择器说明，用于选择、配置或调试 agent preset 的模型看到其工具的哪种形态。"
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-tool-presentation

[English](README.md) | 中文

## 概述

网页版和桌面版使用此插件，根据当前任务、项目和相关历史生成工具说明。[智能体预设](../../preset/agent-preset-registry/README.zh.md)决定模型看到的工具呈现方式。自定义配置可为每个组合选择呈现方式。工具权限独立生效。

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

请在工具呈现条目中显式设置 `mode`。省略此条目时，组合沿用[工具注册表](../tools/README.zh.md)的默认值。下例启用按任务选择工具说明的功能。要启用项目回忆，请配置项目标记和历史会话数量上限。

### 把这一行加入 preset

```yaml
- name: '@deepseek-ai/dsh-agent-tool-presentation'
  inject: [ptcRuntime, sessionProjections]
  config:
    mode: ptc
    adaptive: true
```

| 字段 | 插件默认值 | 网页版和桌面版 | 作用 |
|---|---|---|---|
| `mode` | 必填 | `ptc` | `native` 公开各工具的 schema，`ptc` 公开 `run_code` 和生成的 SDK，`both` 同时提供两者。 |
| `adaptive` | 关闭 | 开启 | 仅在 `ptc` 下按任务选择工具说明。需要会话投影。 |
| `projectMarkers` | 空 | [项目标记列表](../../bundle/web-app/presets/ptc.patch.yml) | 工作目录中至少有一项匹配时才会尝试回忆。 |
| `requestWindow` | 2 | 6 | 识别追问时最多查看的用户请求数，包含当前输入。 |
| `memorySessions` | 0 | 5 | 按工作区顺序选取的其他会话数上限。设为 0 可关闭历史回忆。 |
| `memoryEvents` | 256 | 256 | 每个会话最多分析的末尾事件数。 |
| `learnedTools` | 2 | 2 | 根据历史结果额外展开的只读工具声明数上限。 |

要保留按任务调整工具说明的功能并关闭回忆，请在 `preset-ptc` 的完整配置中，将 `tool-presentation` 的 `config.memorySessions` 设为 `0`。[组合包补丁](../../bundle/web-app/README.zh.md#understand-the-implementation)会替换整行配置。新建会话可使用新版本。

Session Query 从已注册的同一项目文件夹读取历史，排除已删除、已归档、带继承记录的会话和子会话。冷读取可能需要加载完整日志。回忆不需要额外的数据库或模型请求。支持的偏好及重置方法见[项目记忆指南](../../../docs/agent-presets.zh.md)。

选择器借鉴了 [Hindsight 的倒数排名融合方法](https://github.com/hindsightai/hindsight/blob/main/hindsight-api-slim/hindsight_api/engine/search/fusion.py)，在本地会话中分别按主题重合度和时间先后排序，将两个排名的倒数相加。每项已完成的任务只为每个工具提供一次结果。较新的失败会屏蔽更早的成功记录。只允许补充当前可见的只读工具声明。

选择器先读取已领取的用户输入。只有简短追问才会沿用窗口内最近一条具体请求。新任务会替换之前的工具说明。

项目检查只读取目录项元数据。有明确的依赖锁文件时，以它标识包管理器。用户明确指定的工具优先。没有项目标记时，选择依据为当前会话。每次用户请求生成一份系统提示，同一任务的工具步骤复用选择结果。工具权限和审批规则保持不变。

用户要求查看浏览器标签页、上下滚动、将鼠标悬停在控件上、打开 Codex 或 ChatGPT，或新建聊天时，若电脑操作工具可用，SDK 会包含其完整声明。滚动查看先前消息时，只有请求还涉及代码或文件才会加入文件查看说明。仅在已打开的标签页中搜索或滚动到最新消息不会自动选用公共搜索工具。选择器只读取 Chrome 附件标记之前的提问，网页文本无法决定展示哪些工具说明。

自适应 PTC 只暴露一个顶层工具 `run_code`。其 SDK 包含 `describe_tool` 和可用的技能加载器。其他可见绑定在与任务相关之前只列出名称。在程序内调用 `tools.describe_tool({name})` 会返回绑定说明与输入输出 schema。程序返回该值时，结果会记录到日志中。实际工具调用仍受权限限制和审批约束。

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-agent-tool-presentation)是每个受支持字段的穷尽式真源。`mode` 是必填而非有默认值，因为不带这一行的 preset 会继承部署默认值。

### PTC 模式需要什么

`ptc` 和 `both` 模式要求运行时语言有对应的 SDK 渲染器。网页端和桌面端使用 [Node 运行时](../../ptc-runtime/ptc-runtime-node/README.zh.md)执行 TypeScript。`dsh-tools` 内置 TypeScript 和 Python 渲染器。

### 每个 agent 只声明一次呈现方式

一个 agent 只声明一次呈现方式。同一份组装里的第二次声明会被拒绝而不是合并：对「模型看到哪种形态」给出两个答案是矛盾，不是覆盖。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释该包如何实现上述行为；可观察约定已在[使用本包](#use-this-package)中完整说明。

### 设计理念

工具注册表搬不进 preset：它的消费方全在宿主平面——agent loop（智能体循环）读它的调度器，API proxy 读它的展示转换器，每个工具插件都往里注册——而一个服务只有在所有消费方一起下沉时才能下沉。preset 能拥有的是这份注册表的呈现方式。`ctx.tools.presentAs()` 为挂载作用域声明它，而挂载作用域就是 preset 的常驻挂载，因此该声明覆盖每个加入该 preset 的 agent，一个 PTC mode preset 可以与多个 native preset 同进程并存。每个组合一行，而不是每个会话一行。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`mode` 配置、把 `ctx.tools.presentAs` 接到挂载作用域的 `apply` |
| [`src/adaptive.ts`](src/adaptive.ts) | 识别当前任务并按需提供工具说明。 |
| [`src/selection.ts`](src/selection.ts) | 根据项目和任务特征选择 SDK 声明。 |
| [`src/memory.ts`](src/memory.ts) | 从同一工作区的会话中提取偏好并按任务关联度对工具结果排序。 |
| — | 工具注册表负责可见性与分派，因此本插件不发布运行时不变量配套模块。插件根据注册表、会话和项目标记选择工具，不另行保存工具列表。 |

### 行为说明

网页版和桌面版在 `tool-presentation` 条目上显式声明 `ptcRuntime` 和 `sessionProjections` 依赖，注册表可在激活时报告缺少的服务。自定义 `native` 条目无需 PTC 运行时。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

包级约定对大多数消费方已经足够；需要周边领域时再阅读以下页面。

- [tools 包](../tools/README.zh.md)——工具呈现模式与 `presentAs` API。
- [agent-presets 包](../../preset/agent-preset-registry/README.zh.md)——preset 如何组合 agent 及其常驻挂载。
- [Node ptc-runtime 包](../../ptc-runtime/ptc-runtime-node/README.zh.md)——PTC 模式所需的 TypeScript 运行时。
- [PTC mode 执行器塌缩 note](../../../.agents/notes/implemented/bug-fix/2026-08-07-ptc-executor-collapse.zh.md)——通告面与可调用面为何保持一致。
- [core 分组地图](../README.zh.md)——core 各包如何组合。

-----

<a id="model-experience"></a>
## 模型体验

模型通过一条已写入日志的系统提示词间接获得所选 SDK 声明和可用的项目提示。

#### KV Cache 影响

发送给模型的工具保持不变。所选声明或项目提示的变化可能减少前缀复用。选择和 schema 相同时，生成的 SDK 文本保持稳定。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明这一行何时需要特别留意。它们是当前包约束，不是任务积压。

- **运行时仍在宿主平面**——preset 可以选择 PTC mode，却无法自带它所需的 TypeScript 运行时；未组装运行时的部署也就无法组装任何 PTC 模式的 preset。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
