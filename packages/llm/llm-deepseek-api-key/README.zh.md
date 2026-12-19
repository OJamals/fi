---
description: "DeepSeek API key authentication and model discovery."
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-deepseek-api-key

[English](README.md) | 中文

## 概述

默认启用 `autoDiscover`，前台模型选择器在后台检查已保存的 API 端点。配置项优先，刷新失败时保留上次发现的模型。

为 `deepseek-official` 注册独立的鉴权和模型发现插件。通过 [llm-deepseek](../llm-deepseek/README.zh.md) 共用 Messages 请求实现；本包拥有凭据解析和目录可用性判断。

鉴权解析将验证后的 API key 放入 `x-api-key`，供 Messages 和 Files 请求共同使用。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

`enabled` 默认为 `true`。设为 `false` 时，官方推理路由不再注册，但保留配置目录项、凭据和模型目录。用户可在“设置”→“模型”移除 DeepSeek，再通过“添加提供方”恢复；恢复时将 `enabled` 设为 `true`。

`apiKeyEnv` 默认为 `DEEPSEEK_API_KEY`，在每次请求和模型发现时解析凭据。已组合 credentials 服务时，按其优先级解析；只有未组合该服务时才直接读取启动环境。请求时凭据缺失以 `MISSING_CREDENTIAL` 失败；格式错误以 `INVALID_CREDENTIAL` 失败。模型发现在凭据缺失时返回空目录，在模型选择器中隐藏该路由，但保留其设置入口。凭据格式错误和其他读取失败继续上报。添加或删除密钥会影响下一次模型发现。

```yaml
- id: llm-deepseek
  name: '@deepseek-ai/dsh-llm-deepseek-api-key'
  config:
    reasoningEffort: high
    apiKeyEnv: DEEPSEEK_API_KEY
```

端点和凭据引用来自同一次配置解析；进行中的请求保留该快照，后续配置更新仅影响后续请求。账号登录态不影响该路由使用的凭据。

`models` 是该 provider 独立的可配置目录；默认值和协议能力来自共享传输包。目录刷新按确切模型 ID 补全缺失的输入类型，保留显式输入列表和已保存的名称。图片检查按需独立运行。设置命名空间采用 Cordis entry id，没有 entry 时采用插件名。产品保留 official 的 `llm-deepseek` entry id，账号使用 `llm-deepseek-account`。

**获取可用模型**通过独立、显式的 `GET /models` 请求使用 Bearer 身份验证。请求使用编辑器中的草稿地址和密钥；省略时采用解析后的连接地址及已保存凭据。地址末尾的 `/anthropic` 或 `/anthropic/v1` 会先移除，再追加 `/models`，网关路径前缀保持不变。响应提供候选模型的标识、名称、容量和输入类型；只有用户选择并保存后才修改设置。凭据缺失、HTTP 错误、无效或不完整的目录以及超限响应都会显示失败，且拒绝重定向。`modelDiscoveryTimeoutMs` 默认 30,000 毫秒，`modelDiscoveryMaxBytes` 默认 4 MiB；调用方取消也会终止请求。普通会话模型选择器仍读取已配置的目录。

<a id="understand-the-implementation"></a>
## 理解实现

注册和监听随插件生命周期释放。共享 Host 绑定提供附件访问、请求扩展、匿名标识和重试策略的原子更新；本包只注册自己的路由。无需 invariant companion：目录直接由配置派生，不维护独立副本。

<a id="further-exploration"></a>
## 进一步探索

[LLM streaming](../../../docs/subsystems/llm-streaming.zh.md) · [Messages](../llm-deepseek/README.zh.md)

<a id="model-experience"></a>
## 模型体验

### 已鉴权的模型请求

#### What the model sees

`deepseek-official` 请求不包含本插件添加的模型可见文本；请求由共享 Messages 传输序列化。

#### Token effect

鉴权和目录过滤不增加输入 token；实际调用的 token 由所选模型与请求内容决定。

#### KV Cache effect

凭据与目录可用性不进入模型输入；协议传输拥有请求前缀的序列化。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 目录是配置元数据，不验证远端是否接受模型；实际调用仍可能失败。

<a id="dev-note"></a>
### 开发备注

注册与鉴权的测试也覆盖共享传输包中的 Loader 组合场景。
