---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-16-chat-output-preferences

[English](2026-12-16-chat-output-preferences.md) | 中文

## 概述

为 model/options 添加可选的输出格式和回答详略偏好。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-chat-output-preferences
baseline: false
changes:
  - root: "event:model/options"
    previous: "2026-12-14-chat-options"
    after: "cc1fa3f2b992bc5afc974bd8886a86d77b45f96b8ecbd145b661152dcbca5d58"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有事件不含这两个字段，保留原指令。空对象仍重置所有偏好。只有选择了格式和详略时才在提示词中添加对应要求。

<a id="verification"></a>
## 验证

session-models.host.spec.ts 的 28 个测试均通过，涵盖验证、按原文组装提示词和重置。

<a id="dev-note"></a>
## 开发备注

无。
