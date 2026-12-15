---
kind: upgrade-guide
description: "自定义 FileSystem 实现必须支持带防护的补丁、删除和移动操作。"
---

# 在自定义文件系统提供方中实现带防护的补丁操作

[English](guide.md) | 中文

## 变更

`FileSystem` 基类现在要求实现 `patchText`、`deleteFile` 和 `moveFile`。内置本地、沙箱和 SSH 提供方已实现这三个方法。基础组合和 Web 预设在 `edit` 之外也提供 `apply_patch`。显式禁止 `write` 或 `edit` 也会禁止继承的补丁工具。

## 迁移

1. 按[文件系统参考](../../../subsystems/filesystem.zh.md)为每个自定义提供方实现这三个方法。提交时检查版本和沙箱策略。若发布目标后删除移动源失败，须报告这两个结果。
2. 如需保留原有工具集，请在 `tool-fs` 配置中设定 `applyPatch: false`。如使用允许列表且需要补丁编辑，请将 `apply_patch` 加入列表。
3. 编译提供方并验证其拒绝陈旧的源版本，且未改动任何文件。测试一次成功移动，确认目标存在且源文件已删除。
