---
kind: upgrade-guide
description: "Web 和桌面版只提供一个自适应 Cordis 组合，不再提供标准、精简和创造模式的声明。"
---

# 使用自动 Cordis 组合

[English](guide.md) | 中文

## 变更

Web 和桌面版保留自动模式的 ID `ptc`。除非自定义配置声明了原 ID，否则以 `standard`、`minimal` 或 `cordis` 保存的会话会用同一组合重新打开。原日志保持不变。精简模式的持久终端和单独的创造模式工具列表不再随产品提供。自动模式提供 Cordis 检查功能，管理插件时会检查审批权限。

## 迁移

1. 在配置、主目录和包的补丁中移除对 `preset-standard`、`preset-minimal` 和 `preset-cordis` 的覆盖。需要修改时，请为 `preset-ptc` 提供完整配置。移除旧选择器的覆盖项，新会话使用 `ptc`。
2. 如果工作流依赖原有的工具限制，请在恢复前明确配置限制。预设不会授予沙箱权限。
3. 移除网页端和桌面端的 `DSH_TOOLS_MODE` 设置。重启 fi，确认插件清单仅显示一个自动组合。新建会话，验证当前任务所用的工具。
