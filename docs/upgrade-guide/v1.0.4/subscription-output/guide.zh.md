---
kind: upgrade-guide
description: "原生订阅适配器在调用方和配置均未设置输出上限时采用提供方的限制。"
---

# 为原生订阅选择输出上限

[English](guide.md) | 中文

## 变更

在 v1.0.4 中，`@fi/llm-subscriptions` 为 Cline、Kiro、Cursor 和原生 Copilot 设置了 8,192 个 token 的默认上限。上下文窗口估算还可能进一步降低 Kiro、Cursor 和 Copilot 的上限。现在，如果请求和配置均未指定输出上限，这些路由将采用提供方的限制。较长的回答可能消耗更多配额。请求显式指定的 `maxTokens` 优先于配置中的 `defaultMaxTokens`。

## 迁移

1. 如需使用提供方自身的限制，请保留两项设置为空。如需保留旧版默认上限，请在对应配置的 `cordis.patch.yml` 中，在 `fi-subscriptions` 条目的 `config` 下设置 `defaultMaxTokens: 8192`。保留包括 `providers` 在内的其他字段。
2. 对 Web 配置运行 `fi-cli --profile web --dump-config`，或将名称替换为实际使用的配置名称。检查 `fi-subscriptions` 条目中的值是否符合预期。请勿公开配置内容。
3. 重启该配置并使用已连接的模型发送消息。提供方的限制仍然有效。
