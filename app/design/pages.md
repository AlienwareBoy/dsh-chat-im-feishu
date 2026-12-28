# 已设计页面清单

统计日期：2026-12-28。数字按 [README.md](README.md) 的计数规则。改页面后先改这张表。

## 本机工作台，11 页

这些页已经收进 `app/`，共用 [styles.css](../styles.css)。会话页和文档页共用 `renderReader` 外壳，外壳本身不算单独一页。

| 编号 | 页面 | 打开方式 | 渲染入口 |
| --- | --- | --- | --- |
| W1 | 概览 | `/alien-buddy?bot=` | `renderWorkbench` 的 overview |
| W2 | 会话 | `section=sessions` | 会话列表 |
| W3 | 群聊 | `section=chats` | 已加入会话列表 |
| W4 | 文件 | `section=files` | 工作区文件列表 |
| W5 | 文件正文 | `section=files&file=` | 单个本地文件预览 |
| W6 | 技能 | `section=skills` | 工作区技能目录 |
| W7 | 工作流 | `section=workflows` | 工作区工作流目录 |
| W8 | 文档 | `section=docs` | 本机文档和会话引用 |
| W9 | 会话记录 | `/alien-buddy/conversation?bot=&round=` | `renderConversation` |
| W10 | 仓库文档 | 会话页带 `doc=` | `renderDocument` |
| W11 | 会话详情提示 | 登录失败、无权限、记录不存在等 | `page` |

不带 `bot` 打开 `/alien-buddy` 时，概览会列出已接入机器人。这是 W1 的内容变化，不另算一页。

## Desktop 设置，12 页

这些页在 Harness 插件设置里，源码在 `plugin-src/client/`。它们已经有界面，但还没收进工作台。

| 编号 | 页面 | 位置 |
| --- | --- | --- |
| D1 | 飞书机器人列表 | 设置首页 |
| D2 | 接入机器人 | 扫码新建或选择已有应用 |
| D3 | 机器人配置 | 展开后的仓库、执行引擎、会话模式 |
| D4 | 更多设置 · 通用 | 排队或插话 |
| D5 | 更多设置 · 访问设置 | 私聊和群聊权限 |
| D6 | 更多设置 · 会话目录 | 会话目录 |
| D7 | 更多设置 · 群聊 | 群聊响应 |
| D8 | 更多设置 · 指令面板 | 斜杠指令 |
| D9 | 通用设置 · 通用 | 通用设置第一栏 |
| D10 | 通用设置 · 附件 | 附件保留 |
| D11 | 通用设置 · 投递 | 投递开关 |
| D12 | 会话记录 | 设置页里的会话目录入口 |

## 飞书卡片，2 张

| 编号 | 卡片 | 说明 |
| --- | --- | --- |
| C1 | 过程卡 | 轻量过程，不是第二张结果卡 |
| C2 | 结果卡 | Alien Buddy 结果卡，设计说明见 [docs/alien-buddy-card-design.md](../../docs/alien-buddy-card-design.md) |

## 还没收进工作台的部分

后续若要把工作台统计收拢，按这个顺序清点：

1. 先固定本机 11 页，改样式只动 `app/`。
2. Desktop 12 页继续单独存在，只核对品牌名和「产品首页」入口。
3. 飞书 2 张卡片继续按卡片设计稿，不改成网页侧栏。
4. `browser/home.css` 和 `browser/station.mjs` 是旧首页样式，当前不计入在用页面。
