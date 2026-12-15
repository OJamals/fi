---
kind: upgrade-guide
description: "pi-ai 1.10.0 的目录移除了部分旧模型 ID，调整了部分请求限制，并为私有 Chat Completions 网关默认使用 system 角色。"
---

# 检查 pi-ai 模型与网关设置

[English](guide.md) | 中文

## 变更

fi 现使用 pi-ai 1.10.0。与 1.4.0 相比，fi 可加载的提供方内置目录移除了 316 个聊天模型条目，新增了 406 个。Anthropic 移除了两个 Claude Sonnet 4.5 ID。OpenAI 移除了 `gpt-4.1-nano`、`gpt-5-chat-latest`、`o1` 等条目。订阅实时发现与自定义路由仍可提供目录之外的模型。移除条目后，模型不再继承目录默认值。失效的覆盖设置可能导致模型无法解析。

部分保留条目的上下文窗口、输出上限或推理等级有所缩减。OpenRouter 的四个 `~anthropic/claude-*-latest` 别名改用 Anthropic Messages。自定义 Chat Completions 网关默认以 `system` 角色发送系统提示，推理模型也遵循此规则。要求 `developer` 的网关需要显式设置。

## 迁移

1. 打开设置 → 模型。检查提供方诊断、会话选择、预设与默认子智能体模型。为缺失的 ID 选择可用的替代模型。fi 会保留原会话历史。
2. 检查配置和 `cordis.patch.yml` 中的 `providers.<provider>.models` 与 `modelOverrides`，移除失效的覆盖设置。若端点仍提供目录外模型，请参阅[提供方配置指南](../../../../packages/llm/llm-pi-ai/README.zh.md)声明协议、地址、限制和能力。
3. 检查显式输出上限与推理等级。若推理网关要求开发者角色，请为路由或模型设置 `compat.supportsDeveloperRole: true`。
4. 重启配置，确认相关模型无诊断信息，并在每条变更的路由发送简短提示。
