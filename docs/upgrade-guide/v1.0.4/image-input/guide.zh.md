---
kind: upgrade-guide
description: "模型缺少图片元数据时，fi 可能在接收图片前发起需付费的能力检查。"
---

# 未声明图片输入能力时会触发视觉检查

[English](guide.md) | 中文

## 变更

以前，模型未列出输入类型时，部分提供方假定模型只接受文本，另一些则直接接收图片。现在，图片功能需要确认支持情况时，fi 会向所选路由单独发送一张合成图片。ACP 能力协商也会触发检查。提供方可能对该请求收费。检查结果不确定时，fi 会暂时阻止图片提交，并可能返回 `MODEL_IMAGE_INPUT_UNKNOWN`。

## 迁移

1. 保持未声明输入类型的模型配置不变即可自动检查。若要限制受管路由只接收文本，请在 Cordis 配置中为 DeepSeek 模型设置 `inputModalities: [text]`，或为 pi-ai 模型设置 `input: [text]`。
2. 处理附件错误的客户端应允许在收到 `MODEL_IMAGE_INPUT_UNKNOWN` 后重试。默认重试间隔为一分钟。
3. 调用 `ctx.llm.resolveImageInput(provider, model)` 检查所选路由。检查结果明确时会返回布尔值。[LLM 服务](../../../../packages/llm/llm/README.zh.md)列出了缓存和超时设置。
