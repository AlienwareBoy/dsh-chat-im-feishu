# Alien Buddy 工作台

本机统一界面。飞书会话标签在客户端内嵌打开这里，不走 Desktop 插件设置页。页面响应头不限制飞书内嵌来源。

布局参考 `nexus-platform/apps/basic-template-admin`：左侧导航、顶部标题、右侧内容。样式和页面都收在本目录，由插件在稳定本机端口直接返回。

| 文件 | 职责 |
| --- | --- |
| [styles.css](styles.css) | 工作台、会话页、文档页共用样式 |
| [shell.mjs](shell.mjs) | `renderWorkbench` / `renderReader`：按机器人编号渲染各栏目 |

栏目：概览、会话、群聊、文件、技能、工作流、文档。链接带 `bot` 编号，每个机器人只看到自己的工作区。飞书私聊挂「工作台」，群聊挂「工作台·机器人名」，打开的都是这个机器人自己的页面。

设计目录、风格和页面统计见 [design/README.md](design/README.md)。当前本机统一界面 11 页；Desktop 设置 12 页和飞书卡片 2 张另计。
