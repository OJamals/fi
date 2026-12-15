---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-14-chat-options

[English](2026-12-14-chat-options.md) | 中文

## 概述

通过 model/options 事件记录当前对话的指令、温度和输出上限。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-14-chat-options
baseline: false
changes:
  - root: "event:model/options"
    previous: null
    after: "4f675bba88f7bdfd4efd9b850e44124d4a04c051ee3119c0418960e929222d7a"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有会话日志无需转换，继续使用原来的默认值。只有保存改动才会写入此事件。不支持 model/options 的旧版会拒绝读取含有该事件的日志，因为跳过它会丢失指令或恢复过时的生成参数。空对象表示重置。

<a id="verification"></a>
## 验证

session-models.host.spec.ts 验证参数校验、投影、提示词组装、采样与重置。针对五个文件运行的 Vitest 测试共通过 102 项。

<a id="dev-note"></a>
## 开发备注

无。
