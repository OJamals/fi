---
kind: upgrade-guide
description: "fi 不再提供 gemini-cli 订阅路由和 Gemini Code Assist 登录。"
---

# 替换 Gemini Code Assist 路由

[English](guide.md) | 中文

## 变更

fi 已移除 `gemini-cli` 订阅路由及其登录、模型发现和推理功能。Google 已[停止向个人用户提供服务](https://docs.cloud.google.com/gemini/docs/release-notes)，并[停止销售新订阅](https://docs.cloud.google.com/gemini/docs/codeassist/sunset)。部分现有合同在 Google 仍然有效，但使用这些合同的 fi 用户也会受到此次变更影响。Antigravity、Gemini API 和 Google Cloud 的 `google-vertex` 路由仍然独立可用。

## 迁移

1. 在设置 → 模型中连接符合条件的替代服务，并在使用过 Code Assist 的会话中选择该服务。更换提供方可能改变计费方式。fi 会保留现有凭据和会话历史。
2. 从 `@fi/llm-subscriptions` 的自定义配置或设置补丁中移除 `providers.gemini-cli`、`geminiProjectId`、`geminiClientId`、`geminiClientSecret` 和 `geminiCallbackPort`。替换指向 `gemini-cli` 的默认模型或自动化设置，并移除 `fi-subscriptions/gemini-cli` 的自定义授权映射。
3. 重启 fi，确认模型选择器显示替代模型。发送简短提示并检查所选提供方。如果不再需要原来的授权，请在 Google 账号中撤销授权。
