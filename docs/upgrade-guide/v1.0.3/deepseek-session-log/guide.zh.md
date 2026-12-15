---
kind: upgrade-guide
description: "自定义 DeepSeek 网关只有在主机名被显式列入允许名单后才能收到会话日志。"
---

# 自定义网关上的 DeepSeek 会话日志

[English](guide.md) | 中文

## 变更

如果你启用了旧版 DeepSeek 适配器，其会话日志扩展原来会将待发送的事件发到任意已配置的 Messages 端点。现在默认只有 `deepseek.com` 及其子域可以接收这些事件。模型请求仍会发到你配置的网关。此变更不影响 pi-ai 和订阅路由。

## 迁移

1. 如果无需向自定义网关发送会话日志，请勿设置 `FI_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS`。如果可信网关需要完整的会话历史，请在启动 fi 的进程环境中设置此变量。用分号分隔完整的主机名，例如 `gateway.example.org;gateway.example.net`。请勿包含协议、端口或路径。`.env` 文件中的设置不生效。
2. 重启 fi。在启动警告中核对已授权的主机。上传日志还需要启用 `session-log-deepseek` 插件。
3. 新建一个不含敏感内容的测试会话。确认只有已授权的目标会收到 Messages 请求中的 `dsh_session_log` 字段。
