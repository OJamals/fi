---
kind: upgrade-guide
description: "Host 收件箱读取方需要选择队列，提示调用方需要为不同的提交分配不同的请求 ID。"
---

# 更新收件箱读取与模型切换

[English](guide.md) | 中文

## 变更

Host 收件箱投影区分排队和已领取的消息。准备失败会将尚未开始处理的消息放回队列。即使消息已送达，以相同请求 ID 重试仍然幂等。自动压缩会在切换前检查所选模型，并根据可用窗口调整默认余量。

保存**对话设置**会写入必读的 `model/options` 事件。未编辑的已有对话保留原行为。旧版本无法打开包含此事件的日志。

## 迁移

1. 在 Host 上读取 `ctx.sessionProjections.stateOf(session, 'inbox').queues`。Client 仍直接接收队列。如需丢弃恢复的输入，调用 `agent.inbox.clear()`。
2. 仅在重试同一次提交时复用请求 ID。用户再次提交时分配新 ID。
3. 在 `compaction-basic` 前加载 `@deepseek-ai/dsh-session-projection`。对照每个适配器的 `contextWindow` 检查显式 `headroomTokens` 和输出上限。若遇到 `MODEL_SWITCH_COMPACTION_FAILED`，请先修正配置或选择窗口更大的模型，再重试队列中的输入。
4. 保存对话参数前请更新所有共享此配置的客户端。重置可恢复默认值，但不会移除已写入的日志记录。
