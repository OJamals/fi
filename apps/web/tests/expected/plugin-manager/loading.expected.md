- heading "插件" [level=1]
- text: 安装、启用和配置插件
- button "插件说明"
- button "刷新" [disabled]
- button "添加插件" [disabled]
- tablist "插件分区":
  - tab "浏览"
  - tab "已安装" [selected]
  - tab "仓库"
- tabpanel "已安装":
  - heading "Claude 和 Codex 插件" [level=3]
  - text: 0 更改适用于所有工作区的新会话。 请仅启用可信来源。命令会在此计算机运行，服务器将收到工具输入。 尚未从仓库或本地目录安装插件。 主机上的插件目录绝对路径
  - textbox "主机上的插件目录绝对路径"
  - text: 导入会启用受支持的技能、提示词和智能体。请检查各项 MCP 服务器和钩子后再分别启用。
  - button "导入插件" [disabled]
  - heading "连接" [level=3]
  - text: "1"
  - list:
    - listitem:
      - button "查看 电脑操作": 电脑操作
      - text: 允许智能体在获得授权后读取和操作主机上的应用。
  - status "正在读取插件…"

1680px: 4 rows; page/group headers, rows, icons, text lines and blank action spaces align within 0.1px
1000px: 4 rows; page/group headers, rows, icons, text lines and blank action spaces align within 0.1px
Loading: header actions disabled; action spaces are empty 36×20 areas, with no switch placeholders
Loaded: skeleton removed; header actions enabled
Motion: 13 opacity-only pulses, 2000ms; reduced motion stops all pulses
