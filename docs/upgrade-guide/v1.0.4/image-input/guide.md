---
kind: upgrade-guide
description: "Missing image metadata can trigger a billable capability check before fi accepts an image."
---

# Undeclared image input now triggers a visual check

English | [中文](guide.zh.md)

## Change

When a model omitted its input types, some providers assumed text input and others accepted images without checking. fi now sends a separate synthetic image to the selected route when an image feature needs an answer. This includes ACP capability negotiation. The provider can charge for this request. An inconclusive result temporarily blocks image submission and can return `MODEL_IMAGE_INPUT_UNKNOWN`.

## Migration

1. Leave undeclared models unchanged for automatic checks. To enforce text-only operation on a managed route, set the DeepSeek model’s `inputModalities: [text]` or the pi-ai model’s `input: [text]` in your Cordis configuration.
2. In clients that handle attachment errors, treat `MODEL_IMAGE_INPUT_UNKNOWN` as retryable. The default retry interval is one minute.
3. Check the selected route with `ctx.llm.resolveImageInput(provider, model)`. A confirmed answer is a boolean. The [LLM service](../../../../packages/llm/llm/README.md) documents cache and timeout settings.
